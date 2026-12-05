using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public static class NexusProjectFileCreate
{
    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        internal uint Attributes;
        internal System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString
    {
        internal ushort Length, MaximumLength;
        internal IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes
    {
        internal int Length;
        internal IntPtr RootDirectory, ObjectName;
        internal uint Attributes;
        internal IntPtr SecurityDescriptor, SecurityQualityOfService;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoStatus
    {
        internal IntPtr Status, Information;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint sharing,
        IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint GetDriveTypeW(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool GetVolumeInformationByHandleW(SafeFileHandle file, IntPtr label, uint labelSize,
        out uint serial, out uint maxNameLength, out uint flags, StringBuilder filesystem, uint filesystemSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out uint information, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, ref byte information, uint size);
    [DllImport("ntdll.dll")]
    private static extern int NtCreateFile(out IntPtr file, uint access, ref ObjectAttributes attributes,
        out IoStatus io, IntPtr allocation, uint fileAttributes, uint sharing, uint disposition,
        uint options, IntPtr extendedAttributes, uint extendedLength);
    [DllImport("ntdll.dll")]
    private static extern int NtSetInformationFile(SafeFileHandle file, out IoStatus io,
        IntPtr information, uint length, int kind);

    private static readonly Regex Device = new Regex(@"^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    private const string StagingPrefix = ".nexus-create-";
    private const int Collision = unchecked((int)0xC0000035);

    private static void Require(bool condition)
    {
        if (!condition) throw new IOException("Unsafe file creation.");
    }

    private static string[] Components(string value, char separator)
    {
        var pieces = value.Split(separator);
        Require(pieces.Length <= 40);
        foreach (string piece in pieces)
        {
            Require(piece.Length > 0 && piece.Length <= 255 && piece != "." && piece != ".." &&
                !piece.EndsWith(".") && !piece.EndsWith(" ") && !Device.IsMatch(piece) &&
                !piece.StartsWith(StagingPrefix, StringComparison.OrdinalIgnoreCase) &&
                piece.IndexOfAny(Path.GetInvalidFileNameChars()) == -1);
        }
        return pieces;
    }

    private static SafeFileHandle OpenChild(SafeFileHandle directory, string name, bool staging)
    {
        var text = Marshal.StringToHGlobalUni(name);
        var pointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));
        try
        {
            var unicode = new UnicodeString {Length = (ushort)(name.Length * 2),
                MaximumLength = (ushort)(name.Length * 2 + 2), Buffer = text};
            Marshal.StructureToPtr(unicode, pointer, false);
            var attributes = new ObjectAttributes {Length = Marshal.SizeOf(typeof(ObjectAttributes)),
                RootDirectory = directory.DangerousGetHandle(), ObjectName = pointer, Attributes = 0x40};
            IoStatus io;
            IntPtr raw;
            // Exclusive NEW file for staging. Open directories without sharing delete access.
            int status = NtCreateFile(out raw, staging ? 0x110083u : 0x100081u, ref attributes,
                out io, IntPtr.Zero, staging ? 0x80u : 0u, staging ? 0u : 3u, staging ? 2u : 1u,
                staging ? 0x201060u : 0x200021u, IntPtr.Zero, 0);
            GC.KeepAlive(directory);
            Require(status >= 0);
            return new SafeFileHandle(raw, true);
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
            Marshal.FreeHGlobal(text);
        }
    }

    private static string DirectoryIdentity(SafeFileHandle directory, string expectedName, uint volume)
    {
        FileInformation info;
        uint caseFlags;
        Require(GetFileInformationByHandle(directory, out info) &&
            (info.Attributes & (0x10 | 0x400)) == 0x10 && info.Volume == volume);
        Require(GetFileInformationByHandleEx(directory, 23, out caseFlags, 4) && caseFlags == 0);
        var name = new StringBuilder(4096);
        uint length = GetFinalPathNameByHandleW(directory, name, (uint)name.Capacity, 0);
        Require(length > 0 && length < name.Capacity &&
            String.Equals(name.ToString(), @"\\?\" + expectedName, StringComparison.OrdinalIgnoreCase));
        ulong index = ((ulong)info.IndexHigh << 32) | info.IndexLow;
        Require(index != 0);
        return info.Volume.ToString(CultureInfo.InvariantCulture) + ":" + index.ToString(CultureInfo.InvariantCulture);
    }

    private static int Publish(SafeFileHandle stage, SafeFileHandle parent, string name)
    {
        byte[] leaf = Encoding.Unicode.GetBytes(name);
        int rootOffset = IntPtr.Size, lengthOffset = rootOffset + IntPtr.Size, nameOffset = lengthOffset + 4;
        var buffer = Marshal.AllocHGlobal(nameOffset + leaf.Length + IntPtr.Size);
        try
        {
            // FILE_RENAME_INFORMATION, ReplaceIfExists = FALSE, relative to the pinned parent.
            Marshal.WriteIntPtr(buffer, IntPtr.Zero);
            Marshal.WriteIntPtr(buffer, rootOffset, parent.DangerousGetHandle());
            Marshal.WriteInt32(buffer, lengthOffset, leaf.Length);
            Marshal.Copy(leaf, 0, IntPtr.Add(buffer, nameOffset), leaf.Length);
            IoStatus io;
            int result = NtSetInformationFile(stage, out io, buffer, (uint)(nameOffset + leaf.Length + IntPtr.Size), 10);
            GC.KeepAlive(parent);
            return result;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    private static void ClearDeleteOnClose(SafeFileHandle stage)
    {
        var flags = Marshal.AllocHGlobal(4);
        try
        {
            Marshal.WriteInt32(flags, 8); // FILE_DISPOSITION_ON_CLOSE without DELETE
            IoStatus io;
            Require(NtSetInformationFile(stage, out io, flags, 4, 64) >= 0);
        }
        finally { Marshal.FreeHGlobal(flags); }
    }

    private static SafeFileHandle OpenPath(string fullPath, string drive, uint volume, List<SafeFileHandle> directories)
    {
        Require(fullPath.StartsWith(drive, StringComparison.OrdinalIgnoreCase));
        var directory = directories[0];
        string path = drive.TrimEnd('\\');
        foreach (string part in Components(fullPath.Substring(3), '\\'))
        {
            directory = OpenChild(directory, part, false);
            directories.Add(directory);
            path += "\\" + part;
            DirectoryIdentity(directory, path, volume);
        }
        return directory;
    }

    public static void Run()
    {
        var directories = new List<SafeFileHandle>();
        SafeFileHandle stage = null;
        bool published = false;
        string result = "blocked";
        try
        {
            var root = Utf8.GetString(Convert.FromBase64String(Console.ReadLine()));
            var relative = Utf8.GetString(Convert.FromBase64String(Console.ReadLine()));
            var stagingRoot = Utf8.GetString(Convert.FromBase64String(Console.ReadLine()));
            var expected = Console.ReadLine().Split('/');
            var bytes = Convert.FromBase64String(Console.ReadLine());
            var digest = Console.ReadLine();
            long expires = Int64.Parse(Console.ReadLine(), CultureInfo.InvariantCulture);
            Require(IntPtr.Size == 8 && Regex.IsMatch(root, @"^[A-Za-z]:\\[^\\/]") && root.Length < 2048 &&
                relative.Length < 2048 && relative.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) &&
                String.Equals(Path.GetFileName(stagingRoot), ".nexus", StringComparison.OrdinalIgnoreCase) &&
                bytes.Length <= 16384);
            using (var hash = SHA256.Create())
                Require(String.Equals(BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", ""),
                    digest, StringComparison.OrdinalIgnoreCase));
            var parts = Components(relative, '/');
            Require(expected.Length == parts.Length);
            string drive = root.Substring(0, 3);
            Require(GetDriveTypeW(drive) == 3);
            var parent = CreateFileW(@"\\?\" + drive, 0x81, 3, IntPtr.Zero, 3, 0x2200000, IntPtr.Zero);
            directories.Add(parent);
            var filesystem = new StringBuilder(32);
            uint volume = 0, length, flags;
            Require(!parent.IsInvalid && GetVolumeInformationByHandleW(parent, IntPtr.Zero, 0, out volume,
                out length, out flags, filesystem, (uint)filesystem.Capacity) && filesystem.ToString() == "NTFS");
            parent = OpenPath(root, drive, volume, directories);
            string path = root;
            Require(DirectoryIdentity(parent, path, volume) == expected[0]);
            for (int i = 0; i < parts.Length - 1; i++)
            {
                parent = OpenChild(parent, parts[i], false);
                directories.Add(parent);
                path += "\\" + parts[i];
                Require(DirectoryIdentity(parent, path, volume) == expected[i + 1]);
            }
            var stagingDirectory = OpenPath(stagingRoot, drive, volume, directories);
            Console.WriteLine("ready");
            Require(Console.ReadLine() == "go" && expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            stage = OpenChild(stagingDirectory, StagingPrefix + Guid.NewGuid().ToString("N"), true);
            using (var borrowed = new SafeFileHandle(stage.DangerousGetHandle(), false))
            using (var stream = new FileStream(borrowed, FileAccess.ReadWrite))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
                stream.Position = 0;
                using (var hash = SHA256.Create())
                    Require(String.Equals(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", ""),
                        digest, StringComparison.OrdinalIgnoreCase));
            }
            Console.WriteLine("staged");
            Require(Console.ReadLine() == "publish" && expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            FileInformation stagedInfo;
            Require(GetFileInformationByHandle(stage, out stagedInfo) && stagedInfo.Links == 1);
            int renamed = Publish(stage, parent, parts[parts.Length - 1]);
            if (renamed >= 0) ClearDeleteOnClose(stage);
            published = renamed >= 0;
            result = published ? "created" : renamed == Collision ? "exists" : "blocked";
        }
        catch { }
        finally
        {
            if (stage != null)
            {
                byte delete = 1;
                if (!published) SetFileInformationByHandle(stage, 4, ref delete, 1);
                stage.Dispose();
            }
            for (int i = directories.Count - 1; i >= 0; i--) directories[i].Dispose();
        }
        Console.WriteLine(result);
    }
}
