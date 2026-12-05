import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ProjectError} from './project-files.mjs';

// The backend supplies this entire program. Browser inputs never become command arguments.
const pickerProgram = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class NexusProjectFolderDialog
{
    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    // IFileDialog vtable order, starting with IModalWindow.Show.
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr value);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint kind, out IntPtr name);
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    public static string Pick()
    {
        var dialog = (IFileDialog)new FileOpenDialog();
        try
        {
            const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800;
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist);
            dialog.SetTitle("Select project folder");
            dialog.SetOkButtonLabel("Select Project");
            int status = dialog.Show(GetForegroundWindow());
            if (status == unchecked((int)0x800704C7)) return null;
            Marshal.ThrowExceptionForHR(status);
            IShellItem item;
            dialog.GetResult(out item);
            try
            {
                const uint FileSystemPath = 0x80058000;
                IntPtr name;
                item.GetDisplayName(FileSystemPath, out name);
                try { return Marshal.PtrToStringUni(name); }
                finally { Marshal.FreeCoTaskMem(name); }
            }
            finally { Marshal.ReleaseComObject(item); }
        }
        finally { Marshal.ReleaseComObject(dialog); }
    }
}
'@
$folder = [NexusProjectFolderDialog]::Pick()
if ($null -eq $folder) { [Console]::WriteLine('null') }
else { [Console]::WriteLine((ConvertTo-Json -InputObject $folder -Compress)) }
`;

export function pickProjectFolder(signal) {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !systemRoot) {
    throw new ProjectError(503, 'The native project folder picker requires Windows.');
  }
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(pickerProgram, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const unavailable = () => new ProjectError(503, 'Could not open the Windows folder picker. Try again from the local Windows desktop.');
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
      shell: false, windowsHide: true, signal, timeout: 120000, cwd: path.join(systemRoot, 'System32'),
      env: {SystemRoot: systemRoot, WINDIR: systemRoot, TEMP: tmpdir(), TMP: tmpdir()},
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    let failed = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', text => {
      if (failed) return;
      output += text;
      if (output.length > 32768) {
        failed = true;
        child.kill();
      }
    });
    child.once('error', () => { failed = true; });
    child.once('close', code => {
      if (code !== 0 || signal.aborted || failed) return reject(unavailable());
      try {
        const folder = JSON.parse(output);
        if (folder === null || (typeof folder === 'string' && folder.length <= 4096)) return resolve(folder);
      } catch {}
      reject(unavailable());
    });
  });
}
