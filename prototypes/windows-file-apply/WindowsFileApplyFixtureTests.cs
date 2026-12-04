using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

namespace Nexus.FileApplyPrototype
{
    // All mutations and fault injections below use a generated temporary test directory.
    internal static class FixtureTests
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern bool MoveFileExW(string from, string to, uint flags);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.I1)]
        private static extern bool CreateSymbolicLinkW(string link, string target, uint flags);

        private const string Before = "approved-original";
        private const string After = "approved-replacement";
        private const string Outside = "outside-canary";
        private static int passed, skipped;

        private static void Assert(bool condition, string error)
        {
            if (!condition) throw new Exception(error);
        }

        private static void Pass(string name, Action action)
        {
            action();
            passed++;
            Console.WriteLine("PASS " + name);
        }

        private static void Reject(Action action)
        {
            try { action(); }
            catch (Rejected) { return; }
            throw new Exception("Expected the preflight to reject the change set.");
        }

        private static string Id(string path)
        {
            using (var handle = Native.OpenRoot(path)) return Native.Identity(handle, true);
        }

        private static Draft Change(string path, bool create = false, string replacement = After)
        {
            return new Draft(path, create, Encoding.UTF8.GetBytes(replacement));
        }

        private static string Digest(string root, string identity, params Draft[] drafts)
        {
            string digest;
            using (Preflight.LockAndValidate(root, identity, drafts, null, out digest)) { }
            return digest;
        }

        private static PinnedBatch Confirm(string root, string identity, string digest, params Draft[] drafts)
        {
            string observed;
            return Preflight.LockAndValidate(root, identity, drafts, digest, out observed);
        }

        private static void Junction(string link, string target)
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/d /c mklink /J \"" + link + "\" \"" + target + "\"") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var child = Process.Start(start))
            {
                var detail = child.StandardOutput.ReadToEnd() + child.StandardError.ReadToEnd();
                child.WaitForExit();
                Assert(child.ExitCode == 0, "Disposable junction creation failed: " + detail);
            }
        }

        private static void ReparseRejected(Action action)
        {
            try { action(); }
            catch (Rejected) { return; }
            // A non-directory reparse point can also be refused by the native directory open.
            catch (Win32Exception error) { if (error.NativeErrorCode == 267) return; throw; }
            throw new Exception("Expected reparse-point refusal.");
        }

        private static int Main()
        {
            var temp = Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar);
            var scratch = Path.Combine(temp, "nexus-native-apply-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            try
            {
                Run(scratch);
                Console.WriteLine("Result: " + passed + " passed, " + skipped + " skipped.");
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                return 1;
            }
            finally
            {
                if (Path.GetDirectoryName(Path.GetFullPath(scratch)) == temp &&
                    (File.GetAttributes(scratch) & FileAttributes.ReparsePoint) == 0)
                    Directory.Delete(scratch, true);
            }
        }

        private static void Run(string scratch)
        {
            var root = Directory.CreateDirectory(Path.Combine(scratch, "registered")).FullName;
            var outside = Directory.CreateDirectory(Path.Combine(scratch, "unregistered")).FullName;
            var outsideFile = Path.Combine(outside, "note.txt");
            File.WriteAllText(outsideFile, Outside);
            var identity = Id(root);
            var target = Path.Combine(root, "note.txt");
            File.WriteAllText(target, Before);
            var draft = Change("note.txt");
            var approved = Digest(root, identity, draft);

            Pass("exact unmodified approval preflights without writing", () => {
                using (Confirm(root, identity, approved, draft))
                    Assert(File.ReadAllText(target) == Before, "Preflight wrote the replacement.");
            });

            Pass("changed bytes or changed approved payload invalidate approval", () => {
                Reject(() => { using (Confirm(root, identity, approved, Change("note.txt", false, "different proposal"))) { } });
                File.WriteAllText(target, "changed after approval");
                Reject(() => { using (Confirm(root, identity, approved, draft)) { } });
                File.WriteAllText(target, Before);
            });

            Pass("file replacement with identical bytes invalidates approval", () => {
                File.Move(target, Path.Combine(root, "previous.txt"));
                File.WriteAllText(target, Before);
                Reject(() => { using (Confirm(root, identity, approved, draft)) { } });
            });
            approved = Digest(root, identity, draft);

            Pass("relative traversal, absolute paths, devices, and alternate streams are rejected", () => {
                foreach (var invalid in new[] {"../note.txt", "dir/../note.txt", "/note.txt", outsideFile,
                    "dir\\note.txt", "note.txt:secret", "NUL.txt", "note.txt.", "dir//note.txt"})
                    Reject(() => Digest(root, identity, Change(invalid)));
            });

            Pass("unregistered root cannot substitute for the approved project", () => {
                Reject(() => { using (Confirm(outside, identity, approved, draft)) { } });
                Reject(() => { using (Confirm(outside, Id(outside), approved, draft)) { } });
                Assert(File.ReadAllText(outsideFile) == Outside, "Outside fixture changed.");
            });

            var parent = Directory.CreateDirectory(Path.Combine(root, "child")).FullName;
            var child = Change("child/note.txt");
            File.WriteAllText(Path.Combine(parent, "note.txt"), Before);
            var childApproval = Digest(root, identity, child);
            Pass("parent directory replacement invalidates approval", () => {
                Directory.Move(parent, Path.Combine(root, "old-child"));
                Directory.CreateDirectory(parent);
                File.WriteAllText(Path.Combine(parent, "note.txt"), Before);
                Reject(() => { using (Confirm(root, identity, childApproval, child)) { } });
            });
            childApproval = Digest(root, identity, child);

            Pass("junction swap is rejected before reading outside the registered root", () => {
                Directory.Move(parent, Path.Combine(root, "prior-child"));
                Junction(parent, outside);
                try { ReparseRejected(() => { using (Confirm(root, identity, childApproval, child)) { } }); }
                finally { Directory.Delete(parent); } // Removes only the disposable fixture junction.
                Assert(File.ReadAllText(outsideFile) == Outside, "Outside fixture changed.");
            });

            var link = Path.Combine(root, "symbolic.txt");
            if (CreateSymbolicLinkW(link, outsideFile, 2))
            {
                try
                {
                    Pass("real Windows file symbolic link is rejected", () =>
                        ReparseRejected(() => Digest(root, identity, Change("symbolic.txt"))));
                }
                finally { File.Delete(link); } // Removes only the disposable fixture symlink.
            }
            else
            {
                var error = Marshal.GetLastWin32Error();
                if (error != 1314 && error != 5 && error != 87) throw new Win32Exception(error);
                skipped++;
                Console.WriteLine("SKIP real Windows symbolic link fixture: Win32 error " + error + ".");
            }

            Pass("an intervening create invalidates an approved absent destination", () => {
                var create = Change("new.txt", true);
                var createApproval = Digest(root, identity, create);
                var created = Path.Combine(root, "new.txt");
                File.WriteAllText(created, "created by someone else");
                Reject(() => { using (Confirm(root, identity, createApproval, create)) { } });
                Assert(File.ReadAllText(created) == "created by someone else", "Existing create target was modified.");
            });

            Pass("pre-existing and concurrent Windows writers are refused", () => {
                using (var competing = new FileStream(target, FileMode.Open, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
                {
                    var refused = false;
                    try { using (Confirm(root, identity, approved, draft)) { } }
                    catch (Win32Exception error) { refused = error.NativeErrorCode == 32; }
                    Assert(refused, "Expected the existing writer to block preflight.");
                }
                using (Confirm(root, identity, approved, draft))
                {
                    var blocked = Task.Run(() => {
                        try { File.WriteAllText(target, "unapproved concurrent write"); return false; }
                        catch (IOException) { return true; }
                    }).GetAwaiter().GetResult();
                    Assert(blocked && File.ReadAllText(target) == Before, "Concurrent write was not blocked.");
                }
            });

            Pass("a pinned parent rejects a concurrent rename", () => {
                Directory.CreateDirectory(parent);
                File.WriteAllText(Path.Combine(parent, "note.txt"), Before);
                var digest = Digest(root, identity, child);
                using (Confirm(root, identity, digest, child))
                {
                    var blocked = Task.Run(() => {
                        try { Directory.Move(parent, Path.Combine(root, "raced-child")); return false; }
                        catch (IOException) { return true; }
                        catch (UnauthorizedAccessException) { return true; }
                    }).GetAwaiter().GetResult();
                    Assert(blocked, "Concurrent parent rename was not blocked.");
                }
            });

            Pass("a stale member rejects the whole batch before any write", () => {
                var second = Path.Combine(root, "second.txt");
                File.WriteAllText(second, Before);
                var secondDraft = Change("second.txt");
                var batch = Digest(root, identity, draft, secondDraft);
                File.WriteAllText(second, "stale member");
                Reject(() => { using (Confirm(root, identity, batch, draft, secondDraft)) { } });
                Assert(File.ReadAllText(target) == Before, "The earlier member was modified.");
            });

            Pass("failure during staging leaves the approved target unchanged", () => {
                var staging = Path.Combine(scratch, "failed-stage.txt");
                using (Confirm(root, identity, approved, draft))
                {
                    try
                    {
                        using (var stream = File.Create(staging))
                        {
                            stream.WriteByte(0x58);
                            stream.Flush(true);
                            throw new IOException("Injected partial staging failure.");
                        }
                    }
                    catch (IOException error) { Assert(error.Message == "Injected partial staging failure.", error.Message); }
                    Assert(File.ReadAllText(target) == Before, "Staging failure modified the target.");
                }
            });

            Pass("atomic replacement is refused while the approved target is pinned", () => {
                var staged = Path.Combine(root, "complete-stage.txt");
                File.WriteAllText(staged, After);
                using (Confirm(root, identity, approved, draft))
                {
                    var replaced = MoveFileExW(staged, target, 1); // MOVEFILE_REPLACE_EXISTING, same volume.
                    Assert(!replaced, "The locked destination unexpectedly accepted replacement.");
                    Assert(File.ReadAllText(target) == Before, "Refused rename changed its target.");
                }
            });

            Pass("controls reproduce both unsafe commit alternatives on disposable files", () => {
                var file = Path.Combine(root, "partial-demo.txt");
                File.WriteAllText(file, Before);
                using (var handle = new FileStream(file, FileMode.Open, FileAccess.Write, FileShare.None))
                {
                    try
                    {
                        handle.WriteByte(0x58);
                        handle.Flush(true);
                        throw new IOException("Injected partial in-place failure.");
                    }
                    catch (IOException error) { Assert(error.Message == "Injected partial in-place failure.", error.Message); }
                }
                Assert(File.ReadAllText(file) != Before && File.ReadAllText(file) != After,
                    "The in-place partial-write counterexample did not reproduce.");

                var staged = Path.Combine(root, "complete-stage.txt");
                using (Confirm(root, identity, approved, draft)) { } // Simulate releasing the check before commit.
                File.Move(target, Path.Combine(root, "moved-after-check.txt"));
                File.WriteAllText(target, "concurrent replacement");
                Assert(MoveFileExW(staged, target, 1), "The unlocked rename counterexample did not reproduce.");
                Assert(File.ReadAllText(target) == After, "The unlocked rename did not overwrite the replacement.");
            });
        }
    }
}
