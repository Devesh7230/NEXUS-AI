using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Nexus.FileApplyPrototype
{
    internal sealed class Rejected : IOException
    {
        internal Rejected(string reason) : base(reason) { }
    }

    internal static class Native
    {
        private const uint DirectoryAttribute = 0x10;
        private const uint ReparseAttribute = 0x400;

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInfo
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
            internal IntPtr Status;
            internal UIntPtr Information;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint sharing,
            IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo information);

        [DllImport("ntdll.dll")]
        private static extern int NtCreateFile(out IntPtr handle, uint access, ref ObjectAttributes attributes,
            out IoStatus io, IntPtr allocationSize, uint fileAttributes, uint shareAccess, uint disposition,
            uint options, IntPtr extendedAttributes, uint extendedLength);

        [DllImport("ntdll.dll")]
        private static extern uint RtlNtStatusToDosError(int status);

        internal static SafeFileHandle OpenRoot(string path)
        {
            // LIST_DIRECTORY | READ_ATTRIBUTES, SHARE_READ, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
            var handle = CreateFileW(path, 0x81, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                handle.Dispose();
                throw new Win32Exception(error);
            }
            return handle;
        }

        internal static SafeFileHandle Child(SafeFileHandle parent, string name, bool directory, bool allowMissing)
        {
            // The caller passes one checked component. The lookup is relative to the retained parent handle.
            var text = Marshal.StringToHGlobalUni(name);
            var unicode = new UnicodeString {
                Length = checked((ushort)(name.Length * 2)), MaximumLength = checked((ushort)(name.Length * 2 + 2)),
                Buffer = text
            };
            var namePointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));
            try
            {
                Marshal.StructureToPtr(unicode, namePointer, false);
                var attributes = new ObjectAttributes {
                    Length = Marshal.SizeOf(typeof(ObjectAttributes)),
                    RootDirectory = parent.DangerousGetHandle(), ObjectName = namePointer,
                    Attributes = 0x40 // OBJ_CASE_INSENSITIVE
                };
                IoStatus io;
                IntPtr raw;
                // SYNCHRONIZE | READ_ATTRIBUTES | (LIST_DIRECTORY or READ_DATA), SHARE_READ, FILE_OPEN.
                // FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT | directory/non-directory.
                var status = NtCreateFile(out raw, 0x100081u, ref attributes, out io,
                    IntPtr.Zero, 0, 1, 1, 0x00200020u | (directory ? 1u : 0x40u), IntPtr.Zero, 0);
                GC.KeepAlive(parent);
                if (status < 0)
                {
                    if (allowMissing && status == unchecked((int)0xC0000034)) return null;
                    throw new Win32Exception(unchecked((int)RtlNtStatusToDosError(status)));
                }
                return new SafeFileHandle(raw, true);
            }
            finally
            {
                Marshal.FreeHGlobal(namePointer);
                Marshal.FreeHGlobal(text);
            }
        }

        internal static string Identity(SafeFileHandle handle, bool directory)
        {
            FileInfo info;
            if (!GetFileInformationByHandle(handle, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if ((info.Attributes & ReparseAttribute) != 0 ||
                ((info.Attributes & DirectoryAttribute) != 0) != directory ||
                (!directory && info.Links != 1) || (info.IndexHigh == 0 && info.IndexLow == 0))
                throw new Rejected("Unsupported filesystem object.");
            return info.Volume.ToString("X8") + ":" + info.IndexHigh.ToString("X8") + info.IndexLow.ToString("X8");
        }
    }

    internal sealed class Draft
    {
        internal readonly string Path;
        internal readonly bool Create;
        private readonly byte[] after;

        internal Draft(string path, bool create, byte[] replacement)
        {
            if (replacement == null || replacement.Length > Preflight.MaxBytes)
                throw new Rejected("Replacement exceeds the prototype size limit.");
            Path = path;
            Create = create;
            after = (byte[])replacement.Clone();
        }

        internal string AfterHash { get { return Preflight.Hash(after); } }
    }

    internal sealed class Observed
    {
        internal readonly string Identity, Parents, BeforeHash;
        internal Observed(string identity, string parents, string beforeHash)
        {
            Identity = identity;
            Parents = parents;
            BeforeHash = beforeHash;
        }
    }

    internal sealed class PinnedBatch : IDisposable
    {
        private readonly List<SafeFileHandle> handles = new List<SafeFileHandle>();
        internal SafeFileHandle Keep(SafeFileHandle handle)
        {
            if (handle != null) handles.Add(handle);
            return handle;
        }

        public void Dispose()
        {
            for (int i = handles.Count - 1; i >= 0; i--) handles[i].Dispose();
            handles.Clear();
        }
    }

    internal static class Preflight
    {
        internal const int MaxBytes = 1024 * 1024;
        private static readonly Regex Device = new Regex(@"^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:[ .]|$)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private static string[] Components(string relative)
        {
            if (String.IsNullOrEmpty(relative) || relative.Length > 2048) throw new Rejected("Invalid relative path.");
            var components = relative.Split('/');
            if (components.Length > 40) throw new Rejected("Path is too deep.");
            foreach (var component in components)
            {
                if (component.Length == 0 || component.Length > 255 || component == "." || component == ".." ||
                    component.EndsWith(" ", StringComparison.Ordinal) || component.EndsWith(".", StringComparison.Ordinal) ||
                    Device.IsMatch(component) || component.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                    throw new Rejected("Invalid relative path component.");
            }
            return components;
        }

        internal static string Hash(byte[] bytes)
        {
            using (var sha = SHA256.Create()) return Convert.ToBase64String(sha.ComputeHash(bytes));
        }

        private static string HashTarget(SafeFileHandle handle)
        {
            // The borrowed wrapper leaves the original share-denying handle pinned.
            using (var wrapper = new SafeFileHandle(handle.DangerousGetHandle(), false))
            using (var stream = new FileStream(wrapper, FileAccess.Read))
            {
                if (stream.Length > MaxBytes) throw new Rejected("Existing file exceeds the prototype size limit.");
                using (var sha = SHA256.Create()) return Convert.ToBase64String(sha.ComputeHash(stream));
            }
        }

        private static Observed Observe(SafeFileHandle root, PinnedBatch batch, Draft draft)
        {
            var parts = Components(draft.Path);
            var parent = root;
            var parents = new List<string>();
            for (var i = 0; i < parts.Length - 1; i++)
            {
                parent = batch.Keep(Native.Child(parent, parts[i], true, false));
                parents.Add(Native.Identity(parent, true));
            }
            var target = batch.Keep(Native.Child(parent, parts[parts.Length - 1], false, draft.Create));
            var parentIds = String.Join("/", parents);
            if (draft.Create)
            {
                if (target != null) throw new Rejected("Create destination already exists.");
                return new Observed("", parentIds, "");
            }
            return new Observed(Native.Identity(target, false), parentIds, HashTarget(target));
        }

        // The caller supplies a trusted, registered root and its identity separately from the approved change set.
        // No mutation method exists. A matching digest is not an authorization token.
        internal static PinnedBatch LockAndValidate(string registeredRoot, string registeredIdentity, Draft[] drafts,
            string approvedDigest, out string observedDigest)
        {
            if (drafts == null || drafts.Length < 1 || drafts.Length > 20) throw new Rejected("Invalid change count.");
            var full = Path.GetFullPath(registeredRoot);
            var drive = Path.GetPathRoot(full);
            if (full.StartsWith(@"\", StringComparison.Ordinal) || full == drive ||
                new DriveInfo(drive).DriveType != DriveType.Fixed ||
                !String.Equals(new DriveInfo(drive).DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
                throw new Rejected("The prototype requires a local NTFS directory.");
            var batch = new PinnedBatch();
            try
            {
                var root = batch.Keep(Native.OpenRoot(full));
                var identity = Native.Identity(root, true);
                if (!String.Equals(identity, registeredIdentity, StringComparison.Ordinal))
                    throw new Rejected("Registered root changed or is unauthorized.");

                var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                using (var bytes = new MemoryStream())
                using (var writer = new BinaryWriter(bytes, Encoding.UTF8))
                {
                    writer.Write("NexusWindowsFileApplyPrototype-v1");
                    writer.Write(identity);
                    writer.Write(drafts.Length);
                    foreach (var draft in drafts)
                    {
                        if (!paths.Add(draft.Path)) throw new Rejected("Duplicate target path.");
                        var state = Observe(root, batch, draft);
                        writer.Write(draft.Path);
                        writer.Write(draft.Create);
                        writer.Write(state.Parents);
                        writer.Write(state.Identity);
                        writer.Write(state.BeforeHash);
                        writer.Write(draft.AfterHash);
                    }
                    writer.Flush();
                    observedDigest = Hash(bytes.ToArray());
                }
                if (approvedDigest != null && !String.Equals(approvedDigest, observedDigest, StringComparison.Ordinal))
                    throw new Rejected("Approval is stale. Review the proposed changes again.");
                return batch;
            }
            catch
            {
                batch.Dispose();
                throw;
            }
        }
    }
}
