using System;
using System.IO;
using System.Threading;

public static class CompanionExecutionContextSmoke
{
    static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    static void Reject(Action action, string expected)
    {
        try { action(); }
        catch (Exception error) { Check(error.Message == expected, "expected " + expected + ", got " + error.Message); return; }
        throw new Exception("expected refusal: " + expected);
    }

    static System.Security.AccessControl.DirectorySecurity PrivateDirectoryAcl(
        System.Security.Principal.SecurityIdentifier owner)
    {
        var acl = new System.Security.AccessControl.DirectorySecurity();
        acl.SetOwner(owner);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(owner,
            System.Security.AccessControl.FileSystemRights.FullControl,
            System.Security.AccessControl.InheritanceFlags.ContainerInherit | System.Security.AccessControl.InheritanceFlags.ObjectInherit,
            System.Security.AccessControl.PropagationFlags.None, System.Security.AccessControl.AccessControlType.Allow));
        return acl;
    }

    static System.Security.AccessControl.FileSecurity PrivateFileAcl(
        System.Security.Principal.SecurityIdentifier owner)
    {
        var acl = new System.Security.AccessControl.FileSecurity();
        acl.SetOwner(owner);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(owner,
            System.Security.AccessControl.FileSystemRights.FullControl, System.Security.AccessControl.AccessControlType.Allow));
        return acl;
    }

    static void CreateLink(string mode, string link, string target)
    {
        var psi = new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            "/d /c mklink " + mode + " \"" + link + "\" \"" + target + "\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        using (var proc = System.Diagnostics.Process.Start(psi)) {
            proc.WaitForExit();
            Check(proc.ExitCode == 0, "temporary link creation");
        }
    }

    // One-account synthetic ACL/NTFS fixture; not a qualification of actual
    // production-vs-lab Windows identities. Never touches an installed engine.
    static void InspectStorageFixture(string parent)
    {
        var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
        System.Security.Principal.SecurityIdentifier current;
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent()) current = identity.User;
        // A non-existent fixture SID, not a claimed production user.
        var other = new System.Security.Principal.SecurityIdentifier("S-1-5-21-555055501-555055502-555055503-55505");
        if (current.Equals(other)) throw new Exception("synthetic SID collision");
        Directory.CreateDirectory(context.DataDirectory, PrivateDirectoryAcl(current));
        File.WriteAllText(context.ConfigPath, "{}");
        File.WriteAllText(context.EnginePath, "# fixture only");
        File.SetAccessControl(context.ConfigPath, PrivateFileAcl(current));
        File.SetAccessControl(context.EnginePath, PrivateFileAcl(current));
        Func<int> inspect = () => context.InspectIsolatedStorage(current.Value, other.Value);
        try {
            Check(inspect() == 3, "private NTFS tree checked");
            Reject(() => context.InspectIsolatedStorage(current.Value, current.Value), "MAX3_LAB_STORAGE_IDENTITIES_NOT_DISTINCT");
            Reject(() => context.InspectIsolatedStorage(other.Value, current.Value), "MAX3_LAB_STORAGE_ACCOUNT_MISMATCH");
            var broad = PrivateDirectoryAcl(current);
            broad.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(
                new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.WorldSid, null),
                System.Security.AccessControl.FileSystemRights.Read, System.Security.AccessControl.AccessControlType.Allow));
            Directory.SetAccessControl(context.DataDirectory, broad);
            try { Reject(() => inspect(), "MAX3_LAB_STORAGE_DACL_UNEXPECTED_ACE"); }
            finally { Directory.SetAccessControl(context.DataDirectory, PrivateDirectoryAcl(current)); }
            var unprotected = PrivateDirectoryAcl(current);
            unprotected.SetAccessRuleProtection(false, true);
            Directory.SetAccessControl(context.DataDirectory, unprotected);
            try { Reject(() => inspect(), "MAX3_LAB_STORAGE_DACL_UNPROTECTED"); }
            finally { Directory.SetAccessControl(context.DataDirectory, PrivateDirectoryAcl(current)); }
            var foreignFile = PrivateFileAcl(current);
            foreignFile.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(other,
                System.Security.AccessControl.FileSystemRights.ReadData, System.Security.AccessControl.AccessControlType.Allow));
            File.SetAccessControl(context.ConfigPath, foreignFile);
            try { Reject(() => inspect(), "MAX3_LAB_STORAGE_DACL_UNEXPECTED_ACE"); }
            finally { File.SetAccessControl(context.ConfigPath, PrivateFileAcl(current)); }
            string externalFixture = Path.Combine(parent, "outside-lab.txt");
            string alias = Path.Combine(context.DataDirectory, "alias.txt");
            File.WriteAllText(externalFixture, "synthetic outside file");
            File.SetAccessControl(externalFixture, PrivateFileAcl(current));
            CreateLink("/H", alias, externalFixture);
            try { Reject(() => inspect(), "MAX3_LAB_STORAGE_FILE_ALIAS"); }
            finally { File.Delete(alias); }
            Check(File.ReadAllText(externalFixture) == "synthetic outside file", "outside fixture unchanged");
            string nestedTarget = Path.Combine(parent, "outside-lab-directory");
            Directory.CreateDirectory(nestedTarget);
            string nestedLink = Path.Combine(context.DataDirectory, "nested-link");
            CreateLink("/J", nestedLink, nestedTarget);
            try { Reject(() => inspect(), "MAX3_LAB_REPARSE_POINT"); }
            finally { Directory.Delete(nestedLink); }
            Check(inspect() == 3, "clean tree remains valid");
            Check(File.ReadAllText(context.ConfigPath) == "{}" && File.ReadAllText(context.EnginePath) == "# fixture only",
                "storage check never changes fixture bytes");
            Console.WriteLine("COMPANION_LAB_STORAGE_NTFS_FIXTURE_OK");
        } finally { Directory.Delete(context.DataDirectory, true); }
    }

    // An inert child of the compiled test fixture, never the Companion
    // engine. The grandchild must inherit the same isolated environment.
    static void CheckProbeEnvironment()
    {
        string temp = Environment.GetEnvironmentVariable("TEMP");
        Check(!String.IsNullOrEmpty(temp) && temp == Environment.GetEnvironmentVariable("TMP"), "isolated temporary directory");
        Check(Path.GetFileName(temp) == "tmp" && Path.GetFileName(Path.GetDirectoryName(temp)) == "MEL-Max3-Lab", "temporary scope");
        string root = Path.GetDirectoryName(temp);
        string profile = Path.Combine(root, "profile");
        Check(Environment.GetEnvironmentVariable("HOME") == profile &&
            Environment.GetEnvironmentVariable("USERPROFILE") == profile &&
            Environment.GetEnvironmentVariable("APPDATA") == Path.Combine(profile,"Roaming") &&
            Environment.GetEnvironmentVariable("LOCALAPPDATA") == Path.Combine(profile,"Local") &&
            Environment.GetEnvironmentVariable("GIT_CONFIG_GLOBAL") == Path.Combine(profile,".gitconfig"),
            "all environment-based profile and Git paths stay inside the lab");
        Check(Environment.GetEnvironmentVariable("MEL_LAB_MODE") == "1", "lab context inherited");
        Check(Environment.GetEnvironmentVariable("MEL_COMPANION_HEADLESS") == "1", "headless context inherited");
        Check(Environment.GetEnvironmentVariable("GIT_CONFIG_NOSYSTEM") == "1" &&
            Environment.GetEnvironmentVariable("GIT_TERMINAL_PROMPT") == "0", "inherited Git fence");
        foreach (string key in new[] { "MEL_JOB_PROBE_SECRET", "GH_TOKEN", "GITHUB_TOKEN", "GIT_CONFIG_COUNT",
            "HTTP_PROXY", "HTTPS_PROXY", "SSH_AUTH_SOCK", "MEL_VIA_OBSERVATION_ENGINE_PIPE" })
            Check(Environment.GetEnvironmentVariable(key) == null, "ambient variable leaked: " + key);
        Check(Environment.GetEnvironmentVariable("PATHEXT") == ".EXE", "only native executable extensions");
        Check(Environment.GetEnvironmentVariable("PATH") == Environment.SystemDirectory, "no inherited PATH");
    }

    static void RunProbeChild(string[] args)
    {
        CheckProbeEnvironment();
        string temp = Environment.GetEnvironmentVariable("TEMP");
        if (args[0] == "--job-grandchild") {
            Check(args.Length == 3, "grandchild arguments");
            CompanionLabChildJob.AssertLaunchIdentity(args[1], args[2]);
            File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "grandchild.profile"), "grandchild");
            File.WriteAllText(Path.Combine(temp, "grandchild.ready"), "ready");
            System.Threading.Thread.Sleep(60000);
            return;
        }
        Check(args.Length == 5 && args[1] == temp && args[2] == "space \"quote\" trailing\\", "exact Windows argv roundtrip");
        CompanionLabChildJob.AssertLaunchIdentity(args[3], args[4]);
        File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "child.profile"), "child");
        string self = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
        var psi = new System.Diagnostics.ProcessStartInfo(self, "--job-grandchild " + args[3] + " " + args[4]);
        psi.UseShellExecute = false; psi.CreateNoWindow = true;
        using (var grandchild = System.Diagnostics.Process.Start(psi)) {
            File.WriteAllText(Path.Combine(temp, "child.ready"), grandchild.Id.ToString(System.Globalization.CultureInfo.InvariantCulture));
            // Bounded fallback if the test host aborts before the job closes.
            System.Threading.Thread.Sleep(60000);
        }
    }

    // Inert hosted fixture: separate admission key, no release certificate,
    // no worker HTTP listener and no mission. First prove native bytes, then
    // hold the real pipe open for the separately authenticated worker.
    static void CheckNativeAdmissionPipe(CompanionLabChildJob job, CompanionLabChildJob.Child shell, string temp, System.Security.Principal.SecurityIdentifier current, string parent, string worker)
    {
        var labBytes=new byte[32];var nonce=new byte[32];
        using(var rng=System.Security.Cryptography.RandomNumberGenerator.Create()){rng.GetBytes(labBytes);rng.GetBytes(nonce);}
        string labId=BitConverter.ToString(labBytes).Replace("-","").ToLowerInvariant();
        string pairingId=new string('b',32), deviceId="max3-lab-hosted-native-worker",
            sourceSha=new string('c',40), keyId=new string('d',32);
        var json=new System.Web.Script.Serialization.JavaScriptSerializer();
        byte[] scope;
        using(var sha=System.Security.Cryptography.SHA256.Create())
            scope=sha.ComputeHash(System.Text.Encoding.ASCII.GetBytes(json.Serialize(new[]{
                "mel.max3.native-admission/v1",labId,pairingId,deviceId,sourceSha,keyId})));
        string hex=BitConverter.ToString(scope).Replace("-","").ToLowerInvariant();
        string keyName="MEL-MAX3-LAB-ADMISSION-"+hex;
        var parameters=new System.Security.Cryptography.CngKeyCreationParameters{
            Provider=System.Security.Cryptography.CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=System.Security.Cryptography.CngExportPolicies.None,
            KeyUsage=System.Security.Cryptography.CngKeyUsages.Signing};
        parameters.Parameters.Add(new System.Security.Cryptography.CngProperty("Length",BitConverter.GetBytes(3072),
            System.Security.Cryptography.CngPropertyOptions.None));

        using(var key=System.Security.Cryptography.CngKey.Create(System.Security.Cryptography.CngAlgorithm.Rsa,keyName,parameters)){
            try{
                using(var signer=new System.Security.Cryptography.RSACng(key))
                using(var listener=new CompanionLabNativeSupervisor(job,hex,worker,150000)){
                    listener.Start();
                    using(var client=new System.IO.Pipes.NamedPipeClientStream(".","MEL-Max3-Admission-v1-"+hex,
                        System.IO.Pipes.PipeDirection.InOut,System.IO.Pipes.PipeOptions.Asynchronous)){
                        client.Connect(2500);
                        byte[] challenge=new byte[64];Buffer.BlockCopy(scope,0,challenge,0,32);Buffer.BlockCopy(nonce,0,challenge,32,32);
                        client.Write(challenge,0,challenge.Length);
                        byte[] signature=new byte[384];int offset=0;
                        var clock=System.Diagnostics.Stopwatch.StartNew();
                        while(offset<signature.Length){
                            var ar=client.BeginRead(signature,offset,signature.Length-offset,null,null);
                            int left=2500-(int)Math.Min(2500,clock.ElapsedMilliseconds);
                            Check(left>0&&ar.AsyncWaitHandle.WaitOne(left),"native pipe response deadline");
                            int count=client.EndRead(ar);Check(count>0,"native pipe incomplete response");offset+=count;
                        }
                        byte[] domain=System.Text.Encoding.ASCII.GetBytes("MEL-MAX3-NATIVE-ADMISSION-V1\0");
                        byte[] transcript=new byte[domain.Length+64];Buffer.BlockCopy(domain,0,transcript,0,domain.Length);
                        Buffer.BlockCopy(challenge,0,transcript,domain.Length,64);
                        Check(signer.VerifyData(transcript,signature,System.Security.Cryptography.HashAlgorithmName.SHA256,
                            System.Security.Cryptography.RSASignaturePadding.Pkcs1),"native pipe signature matches exact scope/nonce");
                        transcript[transcript.Length-1]^=1;
                        Check(!signer.VerifyData(transcript,signature,System.Security.Cryptography.HashAlgorithmName.SHA256,
                            System.Security.Cryptography.RSASignaturePadding.Pkcs1),"native pipe proof refuses altered nonce");
                        client.WriteByte(6);
                        byte[] confirmation=new byte[384];offset=0;
                        while(offset<confirmation.Length){
                            var confirmRead=client.BeginRead(confirmation,offset,confirmation.Length-offset,null,null);
                            int left=2500-(int)Math.Min(2500,clock.ElapsedMilliseconds);
                            Check(left>0&&confirmRead.AsyncWaitHandle.WaitOne(left),"native pipe confirmation deadline");
                            int count=client.EndRead(confirmRead);Check(count>0,"native pipe incomplete confirmation");offset+=count;
                        }
                        byte[] finalDomain=System.Text.Encoding.ASCII.GetBytes("MEL-MAX3-NATIVE-ADMISSION-CONFIRM-V1\0");
                        byte[] finalTranscript=new byte[finalDomain.Length+64];Buffer.BlockCopy(finalDomain,0,finalTranscript,0,finalDomain.Length);
                        Buffer.BlockCopy(challenge,0,finalTranscript,finalDomain.Length,64);
                        Check(signer.VerifyData(finalTranscript,confirmation,System.Security.Cryptography.HashAlgorithmName.SHA256,
                            System.Security.Cryptography.RSASignaturePadding.Pkcs1),"native pipe signed confirmation");
                        Check(!signer.VerifyData(finalTranscript,signature,System.Security.Cryptography.HashAlgorithmName.SHA256,
                            System.Security.Cryptography.RSASignaturePadding.Pkcs1),"initial proof cannot substitute for confirmation");
                    }
                    System.Threading.Thread.Sleep(100); // allow the first fixture client to disconnect
                    Check(!listener.DiagnosticStopped,"native pipe stopped after local probe: "+listener.DiagnosticFailure);
                    // Public-only test record in the shared fixture directory.
                    // The worker has read access but not write access here.
                    var pub=signer.ExportParameters(false);
                    var record=new {
                        binding=new {lab_id=labId,pairing_id=pairingId,device_id=deviceId,source_sha=sourceSha,key_id=keyId},
                        modulus=Convert.ToBase64String(pub.Modulus), exponent=Convert.ToBase64String(pub.Exponent), scope=hex
                    };
                    string ready=Path.Combine(parent,"native-admission-public.json");
                    File.WriteAllText(ready+".tmp",json.Serialize(record));
                    File.Move(ready+".tmp",ready);
                    var waitClock=System.Diagnostics.Stopwatch.StartNew();
                    // Hosted fixture only: two cold secondary Windows profiles may each
                    // need tens of seconds before Node even starts. The actual
                    // per-challenge production deadlines are unchanged.
                    Console.WriteLine("MAX3_NATIVE_ADMISSION_FIXTURE_READY");
                    while(!File.Exists(Path.Combine(parent,"native-admission-worker-done.txt"))&&waitClock.ElapsedMilliseconds<90000){
                        Check(!listener.DiagnosticStopped,"native pipe stopped before worker receipt: "+listener.DiagnosticFailure);
                        Check(job.IsExactEngineAdmissionLive(),"engine stopped before worker receipt");
                        System.Threading.Thread.Sleep(50);
                    }
                    Check(File.Exists(Path.Combine(parent,"native-admission-worker-done.txt")),"cross-account worker probe timeout");
                    Check(job.IsExactEngineAdmissionLive(),"engine stopped during cross-account probe");
                    File.WriteAllText(Path.Combine(temp,"ps51.release"), "release");
                    Check(shell.WaitForExit(45000), "native PowerShell context probe timeout (45s)");
                    uint exitCode = shell.ExitCode();
                    Check(exitCode == 0, "native PowerShell context probe exit code " + exitCode);
                    Check(!job.IsExactEngineAdmissionLive(), "exited engine must not admit transport");
                    var stopClock=System.Diagnostics.Stopwatch.StartNew();
                    while(!listener.StopConfirmed && stopClock.ElapsedMilliseconds<18000)
                        System.Threading.Thread.Sleep(50);
                    Check(listener.StopConfirmed,"supervisor must close automatically after engine exit");
                    Reject(() => listener.Start(),"MAX3_LAB_SUPERVISOR_ONE_SHOT");
                    listener.StopAndConfirm();
                    Console.WriteLine("MAX3_NATIVE_SUPERVISOR_EXIT_CONFIRMED_OK");
                }
            }finally{key.Delete();}
        }
        Console.WriteLine("MAX3_NATIVE_ADMISSION_PIPE_CRYPTO_OK");
    }

    // Genuine distributed engine plus genuine native supervisor. Only the
    // hosted worker's model endpoint and fixture approval are synthetic.
    static void CheckActualEngineCompletion(CompanionExecutionContext context, string parent,
        System.Security.Principal.SecurityIdentifier current, System.Security.Principal.SecurityIdentifier other,
        string worker, string labId, string pairingId, string deviceId, string sourceSha, string keyId,
        string psHash, string scriptHash, string authHash, string httpHash, string bootstrapHash)
    {
        var json=new System.Web.Script.Serialization.JavaScriptSerializer();
        byte[] scope;
        using(var sha=System.Security.Cryptography.SHA256.Create())
            scope=sha.ComputeHash(System.Text.Encoding.ASCII.GetBytes(json.Serialize(new[]{
                "mel.max3.native-admission/v1",labId,pairingId,deviceId,sourceSha,keyId})));
        string hex=BitConverter.ToString(scope).Replace("-","").ToLowerInvariant();
        var parameters=new System.Security.Cryptography.CngKeyCreationParameters{
            Provider=System.Security.Cryptography.CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=System.Security.Cryptography.CngExportPolicies.None,
            KeyUsage=System.Security.Cryptography.CngKeyUsages.Signing};
        parameters.Parameters.Add(new System.Security.Cryptography.CngProperty("Length",BitConverter.GetBytes(3072),
            System.Security.Cryptography.CngPropertyOptions.None));
        using(var key=System.Security.Cryptography.CngKey.Create(System.Security.Cryptography.CngAlgorithm.Rsa,
            "MEL-MAX3-LAB-ADMISSION-"+hex,parameters)){
            try{
                using(var signer=new System.Security.Cryptography.RSACng(key))
                using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
                using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash))
                using(var listener=new CompanionLabNativeSupervisor(job,hex,worker,100000)){
                    listener.Start();
                    var pub=signer.ExportParameters(false);
                    var record=new {
                        binding=new {lab_id=labId,pairing_id=pairingId,device_id=deviceId,source_sha=sourceSha,key_id=keyId},
                        modulus=Convert.ToBase64String(pub.Modulus), exponent=Convert.ToBase64String(pub.Exponent), scope=hex
                    };
                    string ready=Path.Combine(parent,"native-actual-engine-public.json");
                    File.WriteAllText(ready+".tmp",json.Serialize(record));
                    File.Move(ready+".tmp",ready);
                    Check(shell.WaitForExit(90000),"actual engine positive run timed out");
                    Check(shell.ExitCode()==0,"actual engine positive run exit "+shell.ExitCode());
                    var stopClock=System.Diagnostics.Stopwatch.StartNew();
                    while(!listener.StopConfirmed && stopClock.ElapsedMilliseconds<18000) Thread.Sleep(50);
                    Check(listener.StopConfirmed && !job.IsExactEngineAdmissionLive(),"actual engine native stop unconfirmed");
                    listener.StopAndConfirm();
                    string journal=Path.Combine(context.DataDirectory,"max3-lab-mimo-result.bin");
                    Check(File.Exists(journal+".lane-lock") && !File.Exists(journal) && !File.Exists(journal+".lab-intent"),
                        "actual engine did not reconcile the result journal");
                    Console.WriteLine("MAX3_NATIVE_ACTUAL_ENGINE_SYNTHETIC_MODEL_RECEIPT_OK");
                }
            }finally{key.Delete();}
        }
    }

    static void InspectChildJobFixture(string parent, System.Security.Principal.SecurityIdentifier other, string worker)
    {
        var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
        System.Security.Principal.SecurityIdentifier current;
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent()) current = identity.User;
        // The hosted harness supplies a second real non-admin local SID.
        CompanionLabChildJob.AssertLaunchIdentity(current.Value, other.Value);
        Reject(() => CompanionLabChildJob.AssertLaunchIdentity(other.Value, current.Value), "MAX3_LAB_CHILD_ACCOUNT_MISMATCH");
        Reject(() => CompanionLabChildJob.AssertLaunchIdentity(current.Value, current.Value), "MAX3_LAB_CHILD_IDENTITIES_NOT_DISTINCT");
        string previous = Environment.GetEnvironmentVariable("MEL_JOB_PROBE_SECRET");
        Environment.SetEnvironmentVariable("MEL_JOB_PROBE_SECRET", "fixture-only-never-inherit");
        Directory.CreateDirectory(context.DataDirectory, PrivateDirectoryAcl(current));
        try {
            File.WriteAllText(context.ConfigPath, "{}");
            File.WriteAllText(context.EnginePath, "# fixture only");
            string temp = Path.Combine(context.DataDirectory, "tmp");
            string profile = Path.Combine(context.DataDirectory, "profile");
            foreach(string path in new[]{temp, profile, Path.Combine(profile,"Roaming")})
                Directory.CreateDirectory(path, PrivateDirectoryAcl(current));
            string local = Path.Combine(profile,"Local");
            Reject(() => CompanionLabChildJob.BuildEnvironment(context), "MAX3_LAB_CHILD_DIRECTORIES_REQUIRED");
            Directory.CreateDirectory(local, PrivateDirectoryAcl(current));
            string source = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
            string image = Path.Combine(context.DataDirectory, "job probe.exe");
            string expectedImageSha;
            using (var stream = File.OpenRead(source))
            using (var digest = System.Security.Cryptography.SHA256.Create())
                expectedImageSha = BitConverter.ToString(digest.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            File.Copy(source, image);
            foreach(string path in new[]{context.ConfigPath,context.EnginePath,image})
                File.SetAccessControl(path, PrivateFileAcl(current));
            Check(context.InspectIsolatedStorage(current.Value, other.Value) == 8, "prelaunch fixture tree");
            var env = CompanionLabChildJob.BuildEnvironment(context);
            Check(env["TEMP"] == temp && env["HOME"] == profile && env["LOCALAPPDATA"] == local &&
                !env.ContainsKey("MEL_JOB_PROBE_SECRET"), "fresh environment");
            var production = CompanionExecutionContext.FromArguments(new string[0], parent);
            Reject(() => CompanionLabChildJob.BuildEnvironment(production), "MAX3_LAB_CHILD_CONTEXT_REQUIRED");
            // Use the actual launch-scoped directory lease. A local
            // executable and system PowerShell must have the same protection.
            using (var working = new CompanionExecutionContext.LabWorkingDirectoryLease(context)) {
                foreach (string path in new[]{context.DataDirectory,temp,profile,Path.Combine(profile,"Roaming"),local}) {
                    string moved = path + ".moved";
                    bool blocked = false;
                    try { Directory.Move(path,moved); }
                    catch(IOException) { blocked = true; }
                    catch(UnauthorizedAccessException) { blocked = true; }
                    finally { if (Directory.Exists(moved)) Directory.Move(moved,path); }
                    Check(blocked,"working directory rename denied while leased: "+Path.GetFileName(path));
                }
            }
            // Positive control for every path after all handles are released.
            foreach (string path in new[]{context.DataDirectory,temp,profile,Path.Combine(profile,"Roaming"),local}) {
                Directory.Move(path,path+".moved");
                Directory.Move(path+".moved",path);
            }
            // A reparse point on the last branch must fail after the previous
            // directories were opened, with all prior leases then released.
            Directory.Move(local,local+".original");
            try {
                CreateLink("/J",local,temp);
                try { Reject(() => { using (var invalid = new CompanionExecutionContext.LabWorkingDirectoryLease(context)) {} },
                    "MAX3_LAB_DIRECTORY_ANCESTRY_INVALID"); }
                finally { Directory.Delete(local); }
            } finally { Directory.Move(local+".original",local); }
            Directory.Move(temp,temp+".moved");
            Directory.Move(temp+".moved",temp);
            Console.WriteLine("MAX3_NATIVE_CHILD_WORKING_DIRECTORY_LEASE_OK");
            // Exercise the same lease used by suspended creation, using only
            // this fixture image; no real engine/production path is involved.
            using (var lease = new CompanionExecutionContext.LabImageLease(image, expectedImageSha, true)) {
                bool blockedWrite = false;
                try { using (var unexpected = new FileStream(image, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) {} }
                catch (IOException) { blockedWrite = true; }
                Check(blockedWrite, "image write denied while leased");
                bool blockedRename = false;
                string moved = image + ".moved";
                try { File.Move(image, moved); }
                catch (IOException) { blockedRename = true; }
                finally { if (File.Exists(moved)) File.Move(moved, image); }
                Check(blockedRename, "image rename denied while leased");
                bool blockedParentRename = false;
                string movedRoot = context.DataDirectory + ".moved";
                try { Directory.Move(context.DataDirectory, movedRoot); }
                catch (IOException) { blockedParentRename = true; }
                catch (UnauthorizedAccessException) { blockedParentRename = true; }
                finally { if (Directory.Exists(movedRoot)) Directory.Move(movedRoot, context.DataDirectory); }
                Check(blockedParentRename, "parent directory rename denied while leased");
            }
            // The handles were released; the inert file is accessible again.
            using (var stream = new FileStream(image, FileMode.Open, FileAccess.Write, FileShare.None)) {}
            Console.WriteLine("COMPANION_LAB_IMAGE_LEASE_FIXTURE_OK");
            string psHash, scriptHash, authHash, httpHash, bootstrapHash;
            string authPath = Path.Combine(context.DataDirectory,"max3-lab-command-auth.ps1");
            string httpPath = Path.Combine(context.DataDirectory,"max3-lab-command-http.ps1");
            string bootstrapPath = Path.Combine(context.DataDirectory,"lab-command-bootstrap-v1.json");
            File.WriteAllText(bootstrapPath,"{\"fixture\":true}");
            File.WriteAllText(authPath,"# inert authentication fixture");
            File.WriteAllText(httpPath,"# inert HTTP fixture");
            foreach(string path in new[]{authPath,httpPath,bootstrapPath})
                File.SetAccessControl(path, PrivateFileAcl(current));
            using (var digest = System.Security.Cryptography.SHA256.Create()) {
                authHash = BitConverter.ToString(digest.ComputeHash(File.ReadAllBytes(authPath))).Replace("-", "").ToLowerInvariant();
                httpHash = BitConverter.ToString(digest.ComputeHash(File.ReadAllBytes(httpPath))).Replace("-", "").ToLowerInvariant();
                bootstrapHash = BitConverter.ToString(digest.ComputeHash(File.ReadAllBytes(bootstrapPath))).Replace("-", "").ToLowerInvariant();
            }
            using (var job = new CompanionLabChildJob(context, current.Value, other.Value)) {
                Reject(() => {
                    using (var duplicate = new CompanionLabChildJob(context, current.Value, other.Value)) {}
                }, "MAX3_LAB_SUPERVISOR_ALREADY_ACTIVE");
                Console.WriteLine("MAX3_NATIVE_SUPERVISOR_EXCLUSIVE_LEASE_OK");
                Reject(() => job.Start(Path.Combine(Environment.SystemDirectory,"cmd.exe"), new string[0], expectedImageSha), "MAX3_LAB_CHILD_IMAGE_OUT_OF_SCOPE");
                Reject(() => job.Start(image, new[] {"--invalid-digest-probe"}, ""), "MAX3_LAB_IMAGE_SHA_REQUIRED");
                Reject(() => job.Start(image, new[] {"--invalid-digest-probe"}, new string('0',64)), "MAX3_LAB_IMAGE_SHA_MISMATCH");
                Check(!File.Exists(Path.Combine(temp, "child.ready")), "invalid digest started no child");
                // Even impersonating the same user must not let a thread token
                // authorize CreateProcess (which uses the process token).
                using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                using (var impersonation = identity.Impersonate()) {
                    Reject(() => job.Start(image, new[] {"--invalid-impersonation-probe"}, expectedImageSha), "MAX3_LAB_CHILD_IMPERSONATION_REFUSED");
                    Reject(() => context.InspectIsolatedStorageForAdmission(current.Value, other.Value), "MAX3_LAB_CHILD_IMPERSONATION_REFUSED");
                }
                Check(!File.Exists(Path.Combine(temp, "child.ready")), "impersonated launch started no child");
                Console.WriteLine("MAX3_NATIVE_CHILD_IMPERSONATION_REFUSED");
                Console.WriteLine("MAX3_NATIVE_STORAGE_IMPERSONATED_ADMISSION_REFUSED");
                // Real Windows PowerShell 5.1 under the same native job and
                // account, using a local inert script at the exact engine path.
                // No network, execution-policy override or production data.
                string ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                using (var stream = File.OpenRead(ps))
                using (var digest = System.Security.Cryptography.SHA256.Create())
                    psHash = BitConverter.ToString(digest.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                Reject(() => job.Start(ps, new[] {"-NoProfile","-NonInteractive","-Command","exit 0"}, psHash),
                    "MAX3_LAB_POWERSHELL_DEDICATED_ENTRY_REQUIRED");
                Console.WriteLine("MAX3_NATIVE_POWERSHELL_GENERIC_ENTRY_REFUSED");
                string command = "param([switch]$Max3Lab,[switch]$Run,[switch]$LabRunOnce,[string]$LabAuthModuleSha256,[string]$LabHttpModuleSha256,[string]$LabProductionSid,[string]$LabBootstrapSha256);if(-not $Max3Lab -or -not $Run -or -not $LabRunOnce -or $LabAuthModuleSha256 -cne '"+authHash+"' -or $LabHttpModuleSha256 -cne '"+httpHash+"' -or $LabProductionSid -cne '"+other.Value+"' -or $LabBootstrapSha256 -cne '" + bootstrapHash + "'){exit 15};$ErrorActionPreference='Stop';" +
                    "if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){exit 11};" +
                    "$i=[Security.Principal.WindowsIdentity]::GetCurrent();try{" +
                    "if($i.User.Value -cne '" + current.Value + "'){exit 12};" +
                    "foreach($group in $i.Groups){if($group.Value -ceq 'S-1-5-32-544'){exit 13}}" +
                    "}finally{$i.Dispose()};" +
                    "$r=[IO.Path]::GetDirectoryName($env:TEMP);$p=[IO.Path]::Combine($r,'profile');" +
                    "if($PWD.Path -cne $r -or $env:TMP -cne $env:TEMP -or $env:HOME -cne $p -or " +
                    "$env:USERPROFILE -cne $p -or $env:LOCALAPPDATA -cne [IO.Path]::Combine($p,'Local') -or " +
                    "$env:APPDATA -cne [IO.Path]::Combine($p,'Roaming') -or " +
                    "$env:GIT_CONFIG_GLOBAL -cne [IO.Path]::Combine($p,'.gitconfig') -or " +
                    "$env:GIT_CONFIG_NOSYSTEM -cne '1' -or $env:GIT_TERMINAL_PROMPT -cne '0' -or " +
                    "$env:MEL_LAB_MODE -cne '1' -or $env:MEL_JOB_PROBE_SECRET -or $env:GH_TOKEN -or $env:GITHUB_TOKEN){exit 14};" +
                    // PowerShell can append .CPL at startup. Test native capture here.
                    "$who=& ([IO.Path]::Combine([Environment]::SystemDirectory,'whoami.exe')) /user /fo csv /nh;" +
                    "if($LASTEXITCODE -ne 0 -or $who -isnot [string] -or !$who.Contains([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)){exit 18};" +
                    "[IO.File]::WriteAllText([IO.Path]::Combine($env:LOCALAPPDATA,'ps51.profile'),'ps51');" +
                    "[IO.File]::WriteAllText([IO.Path]::Combine($env:TEMP,'ps51.temp'),'ps51');" +
                    "$clock=[Diagnostics.Stopwatch]::StartNew();$release=[IO.Path]::Combine($env:TEMP,'ps51.release');" +
                    "while(-not [IO.File]::Exists($release)){if($clock.ElapsedMilliseconds -gt 120000){exit 16};Start-Sleep -Milliseconds 50};exit 0";
                // A cold Windows PowerShell/.NET startup on a fresh profile can
                // exceed the inert child budget. Still fail closed at a bounded
                // deadline; the enclosing job kills every descendant on failure.
                File.WriteAllText(context.EnginePath, command, System.Text.Encoding.UTF8);
                using (var stream = File.OpenRead(context.EnginePath))
                using (var digest = System.Security.Cryptography.SHA256.Create())
                    scriptHash = BitConverter.ToString(digest.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                Reject(() => job.StartPowerShellEngine(psHash, new string('0',64), authHash, httpHash, bootstrapHash), "MAX3_LAB_IMAGE_SHA_MISMATCH");
                Reject(() => job.StartPowerShellEngine(psHash, scriptHash, new string('0',64), httpHash, bootstrapHash), "MAX3_LAB_IMAGE_SHA_MISMATCH");
                Reject(() => job.StartPowerShellEngine(psHash, scriptHash, authHash, new string('0',64), bootstrapHash), "MAX3_LAB_IMAGE_SHA_MISMATCH");
                Reject(() => job.StartPowerShellEngine(psHash, scriptHash, authHash, httpHash, new string('0',64)), "MAX3_LAB_IMAGE_SHA_MISMATCH");
                // A failed bootstrap pin must unwind all earlier leases.
                foreach(string path in new[]{context.EnginePath,authPath,httpPath,bootstrapPath})
                    using (var writer = new FileStream(path,FileMode.Open,FileAccess.Write,FileShare.None)) {}
                Check(!File.Exists(Path.Combine(temp,"ps51.temp")), "invalid script digest launched no engine");
                Check(!job.IsExactEngineAdmissionLive(), "no engine must not admit transport");
                using (var shell = job.StartPowerShellEngine(psHash, scriptHash, authHash, httpHash, bootstrapHash)) {
                    Console.WriteLine("MAX3_NATIVE_POWERSHELL51_PROBE_STARTED");
                    var readyClock = System.Diagnostics.Stopwatch.StartNew();
                    while (!File.Exists(Path.Combine(temp,"ps51.temp")) && readyClock.ElapsedMilliseconds < 45000) {
                        if (shell.WaitForExit(0)) throw new Exception("engine exited before readiness");
                        System.Threading.Thread.Sleep(50);
                    }
                    Check(File.Exists(Path.Combine(temp,"ps51.temp")), "engine readiness timeout");
                    Check(job.IsExactEngineAdmissionLive(), "exact engine live membership and token");
                    Reject(() => job.StartPowerShellEngine(psHash, scriptHash, authHash, httpHash, bootstrapHash), "MAX3_LAB_ENGINE_ALREADY_STARTED");
                    CheckNativeAdmissionPipe(job,shell,temp,current,parent,worker);
                }
                Check(!job.IsExactEngineAdmissionLive(), "disposed engine handle must not admit transport");
                Console.WriteLine("MAX3_NATIVE_ENGINE_ADMISSION_LIFETIME_OK");
                Check(File.ReadAllText(Path.Combine(local,"ps51.profile")) == "ps51" &&
                    File.ReadAllText(Path.Combine(temp,"ps51.temp")) == "ps51" &&
                    !File.Exists(Path.Combine(parent,"ps51.profile")) && !File.Exists(Path.Combine(parent,"ps51.temp")),
                    "native PowerShell writes confined");
                Console.WriteLine("MAX3_NATIVE_POWERSHELL51_CONTEXT_OK");
                // Even after the child handle was disposed, the script cannot
                // be edited or replaced, and a second engine is rejected.
                bool scriptWriteBlocked = false;
                try { using (var writer = new FileStream(context.EnginePath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) {} }
                catch (IOException) { scriptWriteBlocked = true; }
                Check(scriptWriteBlocked, "script remained pinned after child exit");
                bool scriptRenameBlocked = false;
                string movedScript = context.EnginePath + ".moved";
                try { File.Move(context.EnginePath, movedScript); }
                catch (IOException) { scriptRenameBlocked = true; }
                finally { if (File.Exists(movedScript)) File.Move(movedScript, context.EnginePath); }
                Check(scriptRenameBlocked, "script rename refused for job lifetime");
                foreach(string path in new[]{authPath,httpPath,bootstrapPath}) {
                    bool writeBlocked=false, renameBlocked=false;
                    try { using (var writer = new FileStream(path,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)) {} }
                    catch(IOException) { writeBlocked=true; }
                    Check(writeBlocked,"transport module remained pinned after child exit");
                    try { File.Move(path,path+".moved"); }
                    catch(IOException) { renameBlocked=true; }
                    finally { if(File.Exists(path+".moved")) File.Move(path+".moved",path); }
                    Check(renameBlocked,"transport module rename refused");
                }
            }
            using (var reopened = new FileStream(bootstrapPath,FileMode.Open,FileAccess.Write,FileShare.None)) {}
            Console.WriteLine("MAX3_NATIVE_POWERSHELL_BOOTSTRAP_LEASE_OK");
            // No worker and no graceful release on this second launch. The
            // supervisor must stop its exact engine without any caller polling it.
            File.Delete(Path.Combine(temp,"ps51.release"));
            string timeoutScope=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
            var creation=new System.Security.Cryptography.CngKeyCreationParameters{
                Provider=System.Security.Cryptography.CngProvider.MicrosoftSoftwareKeyStorageProvider,
                ExportPolicy=System.Security.Cryptography.CngExportPolicies.None,
                KeyUsage=System.Security.Cryptography.CngKeyUsages.Signing};
            creation.Parameters.Add(new System.Security.Cryptography.CngProperty("Length",BitConverter.GetBytes(3072),
                System.Security.Cryptography.CngPropertyOptions.None));
            using(var timeoutKey=System.Security.Cryptography.CngKey.Create(System.Security.Cryptography.CngAlgorithm.Rsa,
                "MEL-MAX3-LAB-ADMISSION-"+timeoutScope,creation)){
                try{
                    using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
                    using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash))
                    using(var supervisor=new CompanionLabNativeSupervisor(job,timeoutScope,worker,1000)){
                        supervisor.Start();
                        Check(shell.WaitForExit(15000),"supervisor deadline did not stop the child");
                        Check(shell.ExitCode()==2,"expected explicit job termination");
                        var timeoutClock=System.Diagnostics.Stopwatch.StartNew();
                        while(!supervisor.StopConfirmed && timeoutClock.ElapsedMilliseconds<18000)
                            System.Threading.Thread.Sleep(50);
                        Check(supervisor.StopConfirmed && !job.IsExactEngineAdmissionLive(),"deadline stop not confirmed");
                        Reject(()=>supervisor.Start(),"MAX3_LAB_SUPERVISOR_ONE_SHOT");
                        Console.WriteLine("MAX3_NATIVE_SUPERVISOR_DEADLINE_OK");
                    }
                }finally{timeoutKey.Delete();}
            }
            // The previous job is terminal after engine exit. Use a fresh
            // fixture for the independent kill-on-close descendant check.
            using (var job = new CompanionLabChildJob(context, current.Value, other.Value)) {
                using (var child = job.Start(image, new[] { "--job-child", temp, "space \"quote\" trailing\\", current.Value, other.Value }, expectedImageSha)) {
                    string ready = Path.Combine(temp, "child.ready"), second = Path.Combine(temp, "grandchild.ready");
                    var clock = System.Diagnostics.Stopwatch.StartNew();
                    int grandchildId=0;
                    while (clock.ElapsedMilliseconds < 10000) {
                        if (File.Exists(ready) && File.Exists(second) &&
                            Int32.TryParse(File.ReadAllText(ready), out grandchildId) && grandchildId > 0) break;
                        if (child.WaitForExit(0)) throw new Exception("inert child exited before readiness");
                        System.Threading.Thread.Sleep(100);
                    }
                    Check(grandchildId > 0 && File.Exists(second), "both probes ready");
                    using (var direct = System.Diagnostics.Process.GetProcessById(child.Id))
                    using (var grandchild = System.Diagnostics.Process.GetProcessById(grandchildId)) {
                        Check(job.Contains(direct) && job.Contains(grandchild), "both processes are in the same job");
                        Check(!direct.HasExited && !grandchild.HasExited, "both children are active");
                        Check(!job.IsExactEngineAdmissionLive(), "unrelated live job members do not admit transport");
                        // The job, not the short suspended-launch scope,
                        // owns the private directory handles at this point.
                        foreach (string path in new[]{context.DataDirectory,temp,profile,Path.Combine(profile,"Roaming"),local}) {
                            string moved = path + ".live-moved";
                            bool blocked = false;
                            try { Directory.Move(path,moved); }
                            catch (IOException) { blocked = true; }
                            catch (UnauthorizedAccessException) { blocked = true; }
                            finally { if (Directory.Exists(moved)) Directory.Move(moved,path); }
                            Check(blocked,"active job directory rename denied: "+Path.GetFileName(path));
                        }
                        job.Dispose();
                        Check(child.WaitForExit(10000) && grandchild.WaitForExit(10000), "closing job terminates all descendants");
                        Check(!job.IsExactEngineAdmissionLive(), "closed job must not admit transport");
                    }
                    bool rejected = false;
                    try { job.Start(image, new[] {"--job-child"}, expectedImageSha); }
                    catch (ObjectDisposedException) { rejected=true; }
                    Check(rejected, "closed job cannot create new child");
                    Reject(() => job.StopAndConfirm(), "MAX3_LAB_CHILD_STOP_UNCONFIRMED");
                }
            }
            // Positive control: disposing the job releases the script lease.
            using (var writer = new FileStream(context.EnginePath, FileMode.Open, FileAccess.Write, FileShare.None)) {}
            File.Move(context.EnginePath, context.EnginePath + ".moved");
            File.Move(context.EnginePath + ".moved", context.EnginePath);
            Console.WriteLine("MAX3_NATIVE_POWERSHELL_ENGINE_LEASE_OK");
            foreach (string path in new[]{authPath,httpPath,bootstrapPath}) {
                using (var writer = new FileStream(path,FileMode.Open,FileAccess.Write,FileShare.None)) {}
                File.Move(path,path+".released"); File.Move(path+".released",path);
            }
            Console.WriteLine("MAX3_NATIVE_POWERSHELL_TRANSPORT_LEASE_OK");
            foreach (string path in new[]{context.DataDirectory,temp,profile,Path.Combine(profile,"Roaming"),local}) {
                Directory.Move(path,path+".released");
                Directory.Move(path+".released",path);
            }
            Console.WriteLine("MAX3_NATIVE_JOB_DIRECTORY_LIFETIME_OK");
            // Repeat with a fresh native job to qualify an explicit stop
            // independently of the already tested kill-on-close fallback.
            File.Delete(Path.Combine(temp, "child.ready"));
            File.Delete(Path.Combine(temp, "grandchild.ready"));
            using (var job = new CompanionLabChildJob(context, current.Value, other.Value)) {
                using (var child = job.Start(image, new[] { "--job-child", temp, "space \"quote\" trailing\\", current.Value, other.Value }, expectedImageSha)) {
                    string ready = Path.Combine(temp, "child.ready"), second = Path.Combine(temp, "grandchild.ready");
                    var clock = System.Diagnostics.Stopwatch.StartNew();
                    int grandchildId=0;
                    while (clock.ElapsedMilliseconds < 10000) {
                        if (File.Exists(ready) && File.Exists(second) &&
                            Int32.TryParse(File.ReadAllText(ready), out grandchildId) && grandchildId > 0) break;
                        if (child.WaitForExit(0)) throw new Exception("inert child exited before explicit stop");
                        System.Threading.Thread.Sleep(100);
                    }
                    Check(grandchildId > 0 && File.Exists(second), "explicit stop probes ready");
                    using (var direct = System.Diagnostics.Process.GetProcessById(child.Id))
                    using (var grandchild = System.Diagnostics.Process.GetProcessById(grandchildId)) {
                        Check(job.Contains(direct) && job.Contains(grandchild), "explicit stop job membership");
                        Check(!direct.HasExited && !grandchild.HasExited, "explicit stop starts with active descendants");
                        job.StopAndConfirm();
                        Check(child.WaitForExit(1000) && grandchild.WaitForExit(1000), "explicit stop confirms descendant exit");
                        job.StopAndConfirm(); // only a previously confirmed stop is idempotent
                        bool blockedAfterStop = false;
                        try { Directory.Move(temp,temp+".stopped"); }
                        catch (IOException) { blockedAfterStop = true; }
                        catch (UnauthorizedAccessException) { blockedAfterStop = true; }
                        finally { if (Directory.Exists(temp+".stopped")) Directory.Move(temp+".stopped",temp); }
                        Check(blockedAfterStop,"directory lease retained until supervisor disposal");
                    }
                    bool rejected = false;
                    try { job.Start(image, new[] {"--job-child"}, expectedImageSha); }
                    catch (ObjectDisposedException) { rejected=true; }
                    Check(rejected, "confirmed stop cannot create new child");
                }
            }
            Console.WriteLine("MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK");
            // Use the actual packaged source in a native job, never the
            // installed engine. The preflight is non-admitting and read-only.
            string staged = Path.Combine(Path.GetDirectoryName(parent),"engine-preflight");
            foreach(string path in new[]{context.EnginePath,authPath,httpPath}) {
                File.Copy(Path.Combine(staged,Path.GetFileName(path)),path,true);
                File.SetAccessControl(path,PrivateFileAcl(current));
            }
            string labId=new string('a',64), pairingId=new string('b',32), deviceId="max3-lab-fixture",
                sourceSha=new string('c',40), keyId=new string('d',32), mimoDigest=new string('a',64);
            byte[] transportKey=new byte[32], encrypted;
            string keySha;
            // Public synthetic test key, shared only with the disposable hosted worker.
            for(int i=0;i<transportKey.Length;i++) transportKey[i]=0xe5;
            using(var hash=System.Security.Cryptography.SHA256.Create()) {
                keySha=BitConverter.ToString(hash.ComputeHash(transportKey)).Replace("-","").ToLowerInvariant();
                byte[] entropy=hash.ComputeHash(System.Text.Encoding.UTF8.GetBytes(String.Join("|",new[]{
                    "mel.max3.lab-command-bootstrap/v1",current.Value,other.Value,mimoDigest,keySha,
                    labId,pairingId,deviceId,sourceSha,keyId})));
                try { encrypted=System.Security.Cryptography.ProtectedData.Protect(transportKey,entropy,
                    System.Security.Cryptography.DataProtectionScope.CurrentUser); }
                finally { Array.Clear(transportKey,0,transportKey.Length); }
            }
            string envelope="{\"schema\":\"mel.max3.lab-command-bootstrap.v1\",\"lab_sid\":\""+current.Value+
                "\",\"production_sid\":\""+other.Value+"\",\"binding\":{\"lab_id\":\""+labId+"\",\"pairing_id\":\""+pairingId+
                "\",\"device_id\":\""+deviceId+"\",\"source_sha\":\""+sourceSha+"\",\"key_id\":\""+keyId+
                "\"},\"mimo_digest\":\""+mimoDigest+"\",\"transport_key_sha256\":\""+keySha+
                "\",\"key_protected\":\""+Convert.ToBase64String(encrypted)+"\"}";
            File.WriteAllText(bootstrapPath,envelope,new System.Text.UTF8Encoding(false));
            string haltedConfig="{\"server_url\":\"http://127.0.0.1:17693\",\"computer_id\":\""+deviceId+
                "\",\"remote_access_enabled\":false,\"local_compute_enabled\":false,\"local_compute_profile\":\"light\",\"local_compute_gpu_enabled\":false}";
            File.WriteAllText(context.ConfigPath,haltedConfig,new System.Text.UTF8Encoding(false));
            using(var hash=System.Security.Cryptography.SHA256.Create()) {
                scriptHash=BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(context.EnginePath))).Replace("-","").ToLowerInvariant();
                authHash=BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(authPath))).Replace("-","").ToLowerInvariant();
                httpHash=BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(httpPath))).Replace("-","").ToLowerInvariant();
                bootstrapHash=BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(bootstrapPath))).Replace("-","").ToLowerInvariant();
            }
            // A production URL is refused even when the bootstrap is valid.
            File.WriteAllText(context.ConfigPath,haltedConfig.Replace("http://127.0.0.1:17693","https://production.invalid"));
            using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
            using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash,true)) {
                Check(!job.IsExactEngineAdmissionLive(),"preflight must never open command authority");
                Check(shell.WaitForExit(45000) && shell.ExitCode()!=0,"actual engine refused production URL");
            }
            File.WriteAllText(context.ConfigPath,haltedConfig,new System.Text.UTF8Encoding(false));
            using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
            using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash,true)) {
                Check(!job.IsExactEngineAdmissionLive(),"preflight must never open command authority");
                Check(shell.WaitForExit(45000) && shell.ExitCode()==0,"actual engine preflight");
                Check(!job.IsExactEngineAdmissionLive(),"exited preflight cannot admit commands");
            }
            Check(File.ReadAllText(context.ConfigPath)==haltedConfig && File.ReadAllText(bootstrapPath)==envelope,
                "preflight left consent and encrypted bootstrap unchanged");
            Console.WriteLine("MAX3_NATIVE_ACTUAL_ENGINE_PREFLIGHT_OK");
            // The actual run-once entry must refuse HALT before opening a
            // journal or contacting a listener. Then exercise the full
            // function import/CPU sampler/journal gate against an unsigned
            // local responder. This is a refusal fixture, not inference.
            string labJournal=Path.Combine(context.DataDirectory,"max3-lab-mimo-result.bin");
            using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
            using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash)) {
                Check(shell.WaitForExit(45000) && shell.ExitCode()!=0,"actual run-once refused HALTED");
                job.StopAndConfirm();
            }
            Check(!File.Exists(labJournal+".lane-lock") && !File.Exists(labJournal+".lab-intent"),
                "HALTED run did not open journal");
            string enabledConfig=haltedConfig.Replace("\"remote_access_enabled\":false","\"remote_access_enabled\":true")
                .Replace("\"local_compute_enabled\":false","\"local_compute_enabled\":true");
            File.WriteAllText(context.ConfigPath,enabledConfig,new System.Text.UTF8Encoding(false));
            var unsignedListener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,17693);
            unsignedListener.Start();
            int receivedReady=0;
            Exception listenerError=null;
            var rejectReady=new Thread(delegate() {
                try {
                    using(var probe=unsignedListener.AcceptTcpClient()) { } // TCP-only readiness precheck
                    using(var request=unsignedListener.AcceptTcpClient())
                    using(var stream=request.GetStream()) {
                        stream.ReadTimeout=5000;
                        var reader=new System.IO.StreamReader(stream,System.Text.Encoding.ASCII,false,1024,true);
                        string line=reader.ReadLine();
                        if(line!="GET /api/computer/v1/lab-ready HTTP/1.1") throw new IOException("unexpected lab route");
                        string header; int headers=0;
                        do {
                            header=reader.ReadLine();
                            if(header==null || ++headers>64)throw new IOException("invalid fixture headers");
                        } while(header.Length!=0);
                        byte[] denial=System.Text.Encoding.ASCII.GetBytes("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        stream.Write(denial,0,denial.Length);stream.Flush();
                        Interlocked.Increment(ref receivedReady);
                    }
                } catch(Exception error) { listenerError=error; }
            }) {IsBackground=true};
            rejectReady.Start();
            try {
                using(var job=new CompanionLabChildJob(context,current.Value,other.Value))
                using(var shell=job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash)) {
                    Check(shell.WaitForExit(60000) && shell.ExitCode()!=0,"actual run-once refused unsigned authority");
                    job.StopAndConfirm();
                }
            } finally { unsignedListener.Stop(); rejectReady.Join(6000); }
            Check(listenerError==null && receivedReady==1,"actual engine loaded isolated runtime and attempted exactly one readiness");
            Check(File.Exists(labJournal+".lane-lock") && !File.Exists(labJournal+".lab-intent") && !File.Exists(labJournal),
                "unsigned authority could not create durable intent");
            Check(File.ReadAllText(bootstrapPath)==envelope,"run-once left bootstrap unchanged");
            File.WriteAllText(context.ConfigPath,haltedConfig,new System.Text.UTF8Encoding(false));
            Console.WriteLine("MAX3_NATIVE_ACTUAL_ENGINE_RUN_ONCE_REFUSALS_OK");
            File.WriteAllText(context.ConfigPath,enabledConfig,new System.Text.UTF8Encoding(false));
            try {
                CheckActualEngineCompletion(context,parent,current,other,worker,labId,pairingId,deviceId,
                    sourceSha,keyId,psHash,scriptHash,authHash,httpHash,bootstrapHash);
                Check(File.ReadAllText(bootstrapPath)==envelope,"positive run left bootstrap unchanged");
            } finally { File.WriteAllText(context.ConfigPath,haltedConfig,new System.Text.UTF8Encoding(false)); }



            Check(File.ReadAllText(Path.Combine(local, "child.profile")) == "child" &&
                File.ReadAllText(Path.Combine(local, "grandchild.profile")) == "grandchild", "both profile writes confined");
            Check(!File.Exists(Path.Combine(parent, "child.profile")) && !File.Exists(Path.Combine(parent, "grandchild.profile")) &&
                !Directory.Exists(Path.Combine(parent, "MEL")), "parent and production root untouched");
            Console.WriteLine("MAX3_NATIVE_CHILD_PROFILE_ENVIRONMENT_OK");
            Console.WriteLine("COMPANION_LAB_CHILD_JOB_FIXTURE_OK");
        } finally {
            Environment.SetEnvironmentVariable("MEL_JOB_PROBE_SECRET", previous);
            Directory.Delete(context.DataDirectory, true);
        }
    }

    // Called only by the hosted-runner harness. Both SIDs are real disposable
    // local users, not the administrator running CI. The child-job phase
    // exercises the native supervisor and staged engine only, never an installed Companion.
    static void NativeStorageAccountFixture(string[] args)
    {
        Check((args.Length == 5 || args.Length == 6 && args[1]=="child-job") && Environment.OSVersion.Platform == PlatformID.Win32NT, "native storage fixture arguments");
        string phase = args[1], parent = Path.GetFullPath(args[2]);
        Check(Path.GetFileName(parent) == "work" &&
            Path.GetFileName(Path.GetDirectoryName(parent)).StartsWith("max3-native-storage-fixture-", StringComparison.Ordinal),
            "native storage fixture root");
        var lab = new System.Security.Principal.SecurityIdentifier(args[3]);
        var foreign = new System.Security.Principal.SecurityIdentifier(args[4]);
        Check(lab.IsAccountSid() && foreign.IsAccountSid() && !lab.Equals(foreign), "distinct fixture accounts");
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent()) {
            var principal = new System.Security.Principal.WindowsPrincipal(identity);
            Check(identity.User.Equals(phase == "foreign" ? foreign : lab), "wrong effective fixture SID");
            Check(!principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator), "fixture account is administrator");
            var admin = new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.BuiltinAdministratorsSid, null);
            foreach (var group in identity.Groups) Check(!admin.Equals(group), "fixture account has administrator group");
        }
        Check(File.ReadAllText(Path.Combine(parent, "positive-control.txt")) == "native-storage-fixture", "positive control unreadable");
        string root = Path.Combine(parent, "MEL-Max3-Lab");
        if (phase == "child-job") {
            Check(!Directory.Exists(root), "child fixture root already exists");
            Check(args.Length==6,"worker fixture identity required");
            InspectChildJobFixture(parent, foreign, args[5]);
            Console.WriteLine("MAX3_NATIVE_CHILD_NONADMIN_DESCENDANTS_OK");
            return;
        }
        if (phase == "cleanup") {
            if (Directory.Exists(root)) Directory.Delete(root, true);
            Console.WriteLine("MAX3_NATIVE_STORAGE_ACCOUNT_CLEANUP_OK");
            return;
        }
        if (phase == "foreign") {
            foreach (string name in new[] { "computer.json", "MEL-Computer-Companion.ps1" }) {
                string file = Path.Combine(root, name);
                bool readDenied = false, writeDenied = false;
                try { File.ReadAllBytes(file); }
                catch (UnauthorizedAccessException) { readDenied = true; }
                try { using (var handle = File.Open(file, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) {} }
                catch (UnauthorizedAccessException) { writeDenied = true; }
                Check(readDenied && writeDenied, "foreign storage access was not denied: " + name);
            }
            // The context constructor may itself hit the protected path before
            // the effective-SID check. Either refusal is fail-closed.
            bool refused = false;
            try {
                var otherContext = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
                otherContext.InspectIsolatedStorageForAdmission(lab.Value, foreign.Value);
            } catch (UnauthorizedAccessException) { refused = true; }
              catch (InvalidOperationException error) { refused = error.Message == "MAX3_LAB_CHILD_ACCOUNT_MISMATCH"; }
            Check(refused, "native storage inspector accepted a foreign account");
            bool relabelRefused = false;
            try {
                var otherContext = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
                otherContext.InspectIsolatedStorageForAdmission(foreign.Value, lab.Value);
            } catch (UnauthorizedAccessException) { relabelRefused = true; }
              catch (IOException error) { relabelRefused = error.Message == "MAX3_LAB_STORAGE_OWNER_MISMATCH"; }
            Check(relabelRefused, "foreign account relabelled the lab storage as its own");
            Console.WriteLine("MAX3_NATIVE_STORAGE_FOREIGN_ACCOUNT_REFUSED");
            return;
        }
        Check(phase == "create" || phase == "recheck", "invalid native storage phase");
        var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
        if (phase == "create") {
            Check(!Directory.Exists(root), "fixture root already exists");
            Directory.CreateDirectory(root, PrivateDirectoryAcl(lab));
            File.WriteAllText(context.ConfigPath, "{}");
            File.WriteAllText(context.EnginePath, "# fixture only");
            File.SetAccessControl(context.ConfigPath, PrivateFileAcl(lab));
            File.SetAccessControl(context.EnginePath, PrivateFileAcl(lab));
        }
        Check(context.InspectIsolatedStorageForAdmission(lab.Value, foreign.Value) == 3, "actual non-admin lab storage not accepted");
        Reject(() => context.InspectIsolatedStorageForAdmission(foreign.Value, lab.Value), "MAX3_LAB_CHILD_ACCOUNT_MISMATCH");
        Console.WriteLine("MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_OK");
        // Exercise the handle-based descriptor with the actual non-admin
        // owner; an open writer must not be accepted by the read-only scan.
        using (var writer = File.Open(context.ConfigPath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) {
            Reject(() => context.InspectIsolatedStorageForAdmission(lab.Value, foreign.Value),
                "MAX3_LAB_STORAGE_HANDLE_UNAVAILABLE");
        }
        var foreignAce = PrivateFileAcl(lab);
        foreignAce.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(foreign,
            System.Security.AccessControl.FileSystemRights.ReadData, System.Security.AccessControl.AccessControlType.Allow));
        File.SetAccessControl(context.ConfigPath, foreignAce);
        try {
            Reject(() => context.InspectIsolatedStorageForAdmission(lab.Value, foreign.Value),
                "MAX3_LAB_STORAGE_DACL_UNEXPECTED_ACE");
        } finally { File.SetAccessControl(context.ConfigPath, PrivateFileAcl(lab)); }
        Check(context.InspectIsolatedStorageForAdmission(lab.Value, foreign.Value) == 3, "clean native storage recheck");
        Console.WriteLine("MAX3_NATIVE_STORAGE_HANDLE_DACL_OK");
        Check(File.ReadAllText(context.ConfigPath) == "{}" && File.ReadAllText(context.EnginePath) == "# fixture only", "fixture bytes changed");
        Console.WriteLine(phase == "create" ? "MAX3_NATIVE_STORAGE_LAB_ACCOUNT_OK" : "MAX3_NATIVE_STORAGE_LAB_RECHECK_OK");
    }

    public static void Main(string[] args)
    {
        if (args.Length != 0 && args[0] == "--native-storage-privileged-check") {
            Check(args.Length == 4, "privileged fixture arguments");
            Reject(() => CompanionLabChildJob.AssertLaunchIdentity(args[1], args[2]), "MAX3_LAB_CHILD_PRIVILEGED_TOKEN");
            Console.WriteLine("MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_REFUSED");
            string parent = Path.GetFullPath(args[3]);
            Check(Path.GetFileName(parent) == "work" &&
                Path.GetFileName(Path.GetDirectoryName(parent)).StartsWith("max3-native-storage-fixture-", StringComparison.Ordinal),
                "privileged storage fixture root");
            var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, parent);
            var owner = new System.Security.Principal.SecurityIdentifier(args[1]);
            Check(!Directory.Exists(context.DataDirectory), "privileged fixture root already exists");
            Directory.CreateDirectory(context.DataDirectory, PrivateDirectoryAcl(owner));
            try {
                File.WriteAllText(context.ConfigPath, "{}");
                File.WriteAllText(context.EnginePath, "# fixture only");
                File.SetAccessControl(context.ConfigPath, PrivateFileAcl(owner));
                File.SetAccessControl(context.EnginePath, PrivateFileAcl(owner));
                Check(context.InspectIsolatedStorage(args[1], args[2]) == 3, "privileged ACL-only control");
                Reject(() => context.InspectIsolatedStorageForAdmission(args[1], args[2]), "MAX3_LAB_CHILD_PRIVILEGED_TOKEN");
                Check(File.ReadAllText(context.ConfigPath) == "{}" && File.ReadAllText(context.EnginePath) == "# fixture only",
                    "privileged storage admission altered fixture");
                Console.WriteLine("MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED");
            } finally { Directory.Delete(context.DataDirectory, true); }
            return;
        }
        if (args.Length != 0 && args[0] == "--native-storage-account") { NativeStorageAccountFixture(args); return; }
        if (args.Length != 0 && (args[0] == "--job-child" || args[0] == "--job-grandchild")) { RunProbeChild(args); return; }
        Check(args.Length == 0, "unexpected fixture arguments");
        string previousLabMode = Environment.GetEnvironmentVariable("MEL_LAB_MODE");
        try {
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", null);
        string root = Path.GetFullPath(Path.GetTempPath());
        var production = CompanionExecutionContext.FromArguments(new string[0], root);
        var laboratory = CompanionExecutionContext.FromArguments(new[] { "--LAB" }, root);
        var alias = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, root);
        Check(!production.IsLaboratory && laboratory.IsLaboratory && alias.IsLaboratory, "mode");
        Check(production.DataDirectory == Path.Combine(root, "MEL"), "production directory");
        Check(laboratory.DataDirectory == Path.Combine(root, "MEL-Max3-Lab"), "laboratory directory");
        Check(production.ConfigPath == Path.Combine(production.DataDirectory, "computer.json"), "production configuration");
        Check(laboratory.ConfigPath == Path.Combine(laboratory.DataDirectory, "computer.json"), "laboratory configuration");
        Check(production.EnginePath != laboratory.EnginePath, "engine separation");
        Check(production.DesktopMutexName == @"Global\MEL.Companion.Desktop.v2", "production mutex");
        Check(laboratory.DesktopMutexName != production.DesktopMutexName, "mutex separation");
        Check(production.RequiredServer == null && production.RequiredComputerIdPrefix == null, "production restrictions");
        Check(laboratory.RequiredServer == "http://127.0.0.1:17693", "laboratory worker");
        Check(laboratory.RequiredComputerIdPrefix == "max3-lab-", "laboratory identity");
        Check(production.IsConfigurationAllowed("https://production.example", "existing-device"), "production configuration");
        Check(laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-pc-1"), "laboratory configuration");
        Check(!laboratory.IsConfigurationAllowed("https://production.example", "max3-lab-pc-1"), "production URL");
        Check(!laboratory.IsConfigurationAllowed("http://localhost:17693", "max3-lab-pc-1"), "worker alias");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693/", "max3-lab-pc-1"), "non-exact worker URL");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "production-pc"), "production identity");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-"), "empty laboratory identity");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-../pc"), "invalid laboratory identity");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(null), "default mode");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(new[] { "--laboratory" }), "explicit option");
        bool rejected = false;
        try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, ""); }
        catch (ArgumentException) { rejected = true; }
        Check(rejected, "invalid root");
        string fixture = Path.Combine(root, "mel-lab-context-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(fixture);
        try {
            var clean = CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture);
            Check(!Directory.Exists(clean.DataDirectory), "preflight must not create storage");
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, Path.Combine(fixture, "..")); }
            catch (ArgumentException) { rejected = true; }
            Check(rejected, "noncanonical lab root");
            File.WriteAllText(clean.DataDirectory, "fixture");
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
            catch (IOException) { rejected = true; }
            Check(rejected, "laboratory path must be directory");
            File.Delete(clean.DataDirectory);
            Directory.CreateDirectory(clean.DataDirectory);
            Directory.CreateDirectory(clean.ConfigPath);
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
            catch (IOException) { rejected = true; }
            Check(rejected, "configuration must be a regular file");
            Directory.Delete(clean.ConfigPath);
            Directory.Delete(clean.DataDirectory);
            if (Environment.OSVersion.Platform == PlatformID.Win32NT) {
                string target = Path.Combine(fixture, "junction-target");
                Directory.CreateDirectory(target);
                var psi = new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    "/d /c mklink /J \"" + clean.DataDirectory + "\" \"" + target + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (var proc = System.Diagnostics.Process.Start(psi)) {
                    proc.WaitForExit();
                    Check(proc.ExitCode == 0, "temporary junction creation");
                }
                try {
                    rejected = false;
                    try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
                    catch (IOException error) { rejected = error.Message == "MAX3_LAB_REPARSE_POINT"; }
                    Check(rejected, "laboratory junction is rejected");
                } finally { Directory.Delete(clean.DataDirectory); }
                InspectStorageFixture(fixture);
                // Child launch now requires a real non-admin primary token.
                // Its complete fixture runs in the hosted cross-account step.
            }
        } finally { Directory.Delete(fixture, true); }
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", "1");
        Check(CompanionExecutionContext.IsLaboratoryRequested(null), "environment laboratory gate");
        var inherited = CompanionExecutionContext.FromArguments(new string[0], root);
        Check(inherited.IsLaboratory && inherited.DataDirectory == laboratory.DataDirectory, "inherited laboratory context");
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", "0");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(new string[0]), "non-laboratory environment");
        Console.WriteLine("COMPANION_EXECUTION_CONTEXT_OK");
        } finally { Environment.SetEnvironmentVariable("MEL_LAB_MODE", previousLabMode); }
    }
}

