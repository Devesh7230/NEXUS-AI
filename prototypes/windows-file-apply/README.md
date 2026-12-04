# Windows file-apply preflight prototype

This standalone experiment is outside the NEXUS AI runtime. `ApprovalPreflight.cs` opens existing objects for read access only. `WindowsFileApplyFixtureTests.cs` creates a disposable directory under system temp and uses only those fixtures for write and failure experiments.

The preflight accepts a trusted registered root and its filesystem identity. It opens one validated path component at a time, relative to a retained parent handle. It rejects reparse points and multiply linked files. The approval digest covers the registered root identity, ordered relative paths, operation, parent identities, original file identity and content hash, and the proposed bytes' hash. A create must still have an absent target. Validation retains the handles and checks the complete batch before returning. The digest is an integrity check. Authentication, actual approval storage, and Phase 5 project policy would still be enforced by the application before calling any future writer.

## Run on Windows

Run from the repository root. This uses the existing 64-bit .NET Framework compiler and removes its temporary executable after execution.

```powershell
$compiler = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$binary = Join-Path ([IO.Path]::GetTempPath()) ('nexus-native-preflight-' + [guid]::NewGuid().ToString('N') + '.exe')
$helper = (Resolve-Path -LiteralPath 'prototypes/windows-file-apply/ApprovalPreflight.cs').Path
$tests = (Resolve-Path -LiteralPath 'prototypes/windows-file-apply/WindowsFileApplyFixtureTests.cs').Path
try {
  & $compiler /nologo /warnaserror /target:exe /platform:x64 "/out:$binary" $helper $tests
  if ($LASTEXITCODE -ne 0) { throw "Compilation failed ($LASTEXITCODE)." }
  & $binary
  if ($LASTEXITCODE -ne 0) { throw "Fixture tests failed ($LASTEXITCODE)." }
} finally {
  if (Test-Path -LiteralPath $binary) { Remove-Item -LiteralPath $binary }
}
```

## Result and remaining boundary

All 15 fixture checks passed on the tested Windows 10 NTFS volume, including the real symbolic-link and junction cases. These are preflight tests and controlled failure experiments.

An attempted same-volume replacement was refused while the approved target handle denied delete sharing. When the test released that handle first, a concurrent substitute at the destination was overwritten. An injected interruption after the first flushed byte of an in-place edit left contents matching neither the preimage nor the approved replacement. A failed staging write left the target intact. Validation of an absent name also leaves the name unreserved.

The prototype has no commit path. Production needs a verified way to bind validation and mutation without an intervening namespace change, and a verified failure policy for the entire batch. The observed handle behavior covers the test cases on this volume. It establishes no general protection against every Windows rename mechanism, pre-existing filesystem capability, or privileged process. No runtime route, project write operation, or terminal executor uses these files.

## Follow-up design investigation

A handle-relative rename can bind a staged file's destination directory. For a single create, a same-volume staged file and a rename without replacement are candidates to test on a disposable filesystem. A collision must fail without modifying the incumbent. That would not prove atomicity for a batch.

For modification, the documented extended rename accepts a destination directory handle, a name and flags. It has no operand for the expected destination identity or hash. Its POSIX replacement flag can allow replacement while handles to the old object remain valid. It therefore does not establish compare-and-replace against the approved file. Transactional NTFS is also a poor foundation for new production code given Microsoft's recommendation to use alternatives. [Rename information](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information) · [Transactional NTFS](https://learn.microsoft.com/en-us/windows/win32/fileio/transactional-ntfs-portal)

An immutable, app-owned workspace generation with a single publication pointer is another design to evaluate. It would require cooperating readers and would not update arbitrary registered worktrees in place. The existing approval preflight remains read-only while in-place atomicity, destination identity, and recovery from failures remain unverified.
