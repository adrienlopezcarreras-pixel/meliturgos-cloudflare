//go:build windows

// Independent Windows interoperability probe. Test-only, no dependencies,
// network, credentials, provider calls, local actions or privilege escalation.
package main

import (
 "crypto/ecdsa"
 "crypto/elliptic"
 "crypto/rand"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "fmt"
 "io"
 "math/big"
 "os"
 "strconv"
 "strings"
 "syscall"
 "time"
 "unsafe"
)

var kernel = syscall.NewLazyDLL("kernel32.dll")
var pipeServerPID = kernel.NewProc("GetNamedPipeServerProcessId")
var processSession = kernel.NewProc("ProcessIdToSessionId")
var queryImage = kernel.NewProc("QueryFullProcessImageNameW")

type signedStatus struct {
 Protocol string `json:"protocol"`
 Challenge string `json:"challenge"`
 PID uint32 `json:"pid"`
 Session uint32 `json:"session"`
 EngineVersion string `json:"engine_version"`
 Mode string `json:"mode"`
 State string `json:"state"`
 Issued int64 `json:"issued_unix"`
 Signature string `json:"signature"`
}

func peer(h syscall.Handle) (uint32, uint32, error) {
 var p, s uint32
 if ok,_,e := pipeServerPID.Call(uintptr(h),uintptr(unsafe.Pointer(&p)));ok==0||p==0 {return 0,0,fmt.Errorf("pipe server PID: %v",e)}
 if ok,_,e := processSession.Call(uintptr(p),uintptr(unsafe.Pointer(&s)));ok==0||s==0 {return 0,0,fmt.Errorf("pipe server session: %v",e)}
 return p,s,nil
}

func processPin(h syscall.Handle) (string,syscall.Filetime,error) {
 var start,exit,kernelTime,userTime syscall.Filetime
 if e:=syscall.GetProcessTimes(h,&start,&exit,&kernelTime,&userTime);e!=nil{return "",start,e}
 var code uint32
 if e:=syscall.GetExitCodeProcess(h,&code);e!=nil||code!=259{return "",start,fmt.Errorf("server exited or inaccessible")}
 buf:=make([]uint16,32768);n:=uint32(len(buf))
 if ok,_,e:=queryImage.Call(uintptr(h),0,uintptr(unsafe.Pointer(&buf[0])),uintptr(unsafe.Pointer(&n)));ok==0||n==0||n>=uint32(len(buf)){return "",start,fmt.Errorf("server image: %v",e)}
 f,e:=os.Open(syscall.UTF16ToString(buf[:n]));if e!=nil{return "",start,e};defer f.Close()
 info,e:=f.Stat();if e!=nil||info.Size()<=0||info.Size()>128*1024*1024{return "",start,fmt.Errorf("server image size")}
 hash:=sha256.New();if _,e=io.Copy(hash,io.LimitReader(f,128*1024*1024+1));e!=nil{return "",start,e}
 return hex.EncodeToString(hash.Sum(nil)),start,nil
}

func run() error {
 // Pipe name is randomized by the C# test harness, never an arbitrary UNC.
 if len(os.Args)!=9{return fmt.Errorf("usage: probe test-pipe server-pid server-session server-sha x y engine-version expected-state")}
 name:=os.Args[1]
 if !strings.HasPrefix(name,"VIA.Companion.LocalStatus.test.")||len(name)!=len("VIA.Companion.LocalStatus.test.")+32{return fmt.Errorf("invalid test pipe name")}
 if _,e:=hex.DecodeString(strings.TrimPrefix(name,"VIA.Companion.LocalStatus.test."));e!=nil{return e}
 pid,e:=strconv.ParseUint(os.Args[2],10,32);if e!=nil||pid==0{return fmt.Errorf("expected PID")}
 session,e:=strconv.ParseUint(os.Args[3],10,32);if e!=nil||session==0{return fmt.Errorf("expected session")}
 wantHash:=os.Args[4];x,ok:=new(big.Int).SetString(os.Args[5],16);if !ok{return fmt.Errorf("public x")};y,ok:=new(big.Int).SetString(os.Args[6],16);if !ok||!elliptic.P256().IsOnCurve(x,y){return fmt.Errorf("public y")}
 engineVersion:=os.Args[7]
 expectedState:=os.Args[8]
 path,e:=syscall.UTF16PtrFromString("\\\\.\\pipe\\"+name);if e!=nil{return e}
 const securitySQOSPresent=0x00100000
 const securityIdentification=0x00010000
 deadline:=time.Now().Add(5*time.Second)
 var pipe syscall.Handle
 for {
  pipe,e=syscall.CreateFile(path,syscall.GENERIC_READ|syscall.GENERIC_WRITE,0,nil,syscall.OPEN_EXISTING,securitySQOSPresent|securityIdentification,0)
  if e==nil{break}
  if time.Now().After(deadline){return fmt.Errorf("open pipe: %w",e)}
  time.Sleep(40*time.Millisecond)
 }
 defer syscall.CloseHandle(pipe)
 p,s,e:=peer(pipe);if e!=nil||p!=uint32(pid)||s!=uint32(session){return fmt.Errorf("initial peer mismatch: %v",e)}
 process,e:=syscall.OpenProcess(0x1000,false,p);if e!=nil{return e};defer syscall.CloseHandle(process)
 hash,start,e:=processPin(process);if e!=nil||hash!=wantHash{return fmt.Errorf("initial pin mismatch: %v",e)}
 // Random single-use challenge, exact LITE wire frame.
 nonce:=make([]byte,32);if _,e=rand.Read(nonce);e!=nil{return e}
 challenge:=hex.EncodeToString(nonce)
 request:=[]byte("{\"challenge\":\""+challenge+"\"}\n")
 var n uint32
 if e=syscall.WriteFile(pipe,request,&n,nil);e!=nil||int(n)!=len(request){return fmt.Errorf("write request: %v",e)}
 raw:=make([]byte,0,1024);one:=make([]byte,1)
 for len(raw)<4096 {
  if e=syscall.ReadFile(pipe,one,&n,nil);e!=nil||n!=1{return fmt.Errorf("read response: %v",e)}
  if one[0]==10{break};if one[0]<32||one[0]>126{return fmt.Errorf("non ASCII response")};raw=append(raw,one[0])
 }
 if len(raw)==4096{return fmt.Errorf("frame too long")}
 // Match server PID/session and process birth + image pin again while connected.
 p2,s2,e:=peer(pipe);if e!=nil||p2!=p||s2!=s{return fmt.Errorf("post-response peer mismatch: %v",e)}
 hash2,start2,e:=processPin(process);if e!=nil||hash2!=hash||start2!=start{return fmt.Errorf("post-response process pin mismatch: %v",e)}
 var m map[string]json.RawMessage;if e=json.Unmarshal(raw,&m);e!=nil||len(m)!=9{return fmt.Errorf("response field set: %v",e)}
 var v signedStatus;if e=json.Unmarshal(raw,&v);e!=nil{return e}
 now:=time.Now().Unix()
 if v.Protocol!="via.companion.local-status.v1"||v.Challenge!=challenge||v.PID!=p||v.Session!=s||v.EngineVersion!=engineVersion||v.Mode!="LOCAL_ONLY"||v.State!=expectedState||v.Issued>now||now-v.Issued>=10{return fmt.Errorf("response claims mismatch")}
 sig,e:=hex.DecodeString(v.Signature);if e!=nil||len(sig)!=64{return fmt.Errorf("P1363 signature length")}
 canonical:=strings.Join([]string{v.Protocol,v.Challenge,strconv.FormatUint(uint64(v.PID),10),strconv.FormatUint(uint64(v.Session),10),v.EngineVersion,v.Mode,v.State,strconv.FormatInt(v.Issued,10)},"\n")+"\n"
 digest:=sha256.Sum256([]byte(canonical))
 key:=ecdsa.PublicKey{Curve:elliptic.P256(),X:x,Y:y}
 r,t:=new(big.Int).SetBytes(sig[:32]),new(big.Int).SetBytes(sig[32:])
 if !ecdsa.Verify(&key,digest[:],r,t){return fmt.Errorf("bad signature")}
 digest[0]^=1;if ecdsa.Verify(&key,digest[:],r,t){return fmt.Errorf("tampered digest verified")}
 fmt.Println("GO_IPC_SECURITY_IDENTIFICATION_OK "+v.State)
 return nil
}
func main(){if e:=run();e!=nil{fmt.Fprintln(os.Stderr,e);os.Exit(1)}}
