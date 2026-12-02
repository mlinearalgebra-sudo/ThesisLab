"""Mandatory release cases. A shared suite is run once; each case requires its own completion markers."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import mimetypes
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
GROUPS={"CIT":("citations",6),"PDF":("pdf-layout",3),"UPL":("document-upload",3),"CORE":("core",4)}
REQUIRED={f"{prefix}-{i:02d}":group for prefix,(group,n) in GROUPS.items() for i in range(1,n+1)}


def read(path):
    def unique(pairs):
        result={}
        for key,value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON key {key} in {path}")
            result[key]=value
        return result
    return json.loads(path.read_text(),object_pairs_hook=unique)


def require(value,message):
    if not value:
        raise ValueError(message)


def catalog(here=HERE):
    manifest=read(here/"manifest.json")
    cases,jobs={},manifest["jobs"]
    require(manifest["version"]==1 and isinstance(jobs,dict),"manifest version/jobs")
    scripts=set()
    for name,argv in jobs.items():
        require(isinstance(argv,list) and len(argv)>=2 and all(isinstance(s,str) for s in argv),name)
        require(argv[0] in ("node","python"),name)
        entries=[s for s in argv[1:] if s.endswith((".py",".mjs"))]
        require(len(entries)==1 and (here/entries[0]).is_file(),f"missing entry {name}")
        scripts.add(entries[0])
    for rel in manifest["cases"]:
        path=here/rel
        spec=read(path)
        id=spec["id"]
        require(id not in cases and id in REQUIRED,f"duplicate or unknown case {id}")
        require(rel==f"cases/{REQUIRED[id]}/{id}/case.json",f"{id} path")
        require(spec["priority"]=="required" and spec["runtime"] and spec["scenario"],f"{id} metadata")
        require(spec["input"].startswith("input/") and spec["expected"]=="expected.json",f"{id} inputs")
        inputs=read(path.parent/spec["input"])
        expected=read(path.parent/spec["expected"])
        for fixture in spec["fixtures"]+inputs.get("generators",[]):
            require((here.parent/fixture).is_file(),f"{id} missing fixture {fixture}")
        bound=spec["jobs"]
        checks=expected["checks"]
        require(bound and set(bound)<=jobs.keys() and len(set(bound))==len(bound) and set(checks)==set(bound),f"{id} unbound test")
        require(all(isinstance(ms,list) and ms and all(isinstance(m,str) and m for m in ms) for ms in checks.values()),f"{id} assertions")
        cases[id]=(spec,checks)
    require(cases.keys()==REQUIRED.keys(),f"missing mandatory cases {sorted(REQUIRED.keys()-cases.keys())}")
    require(set(manifest["cases"])=={str(p.relative_to(here)) for p in (here/"cases").glob("*/*/case.json")},"unindexed cases")
    require(jobs.keys()=={job for spec,_ in cases.values() for job in spec["jobs"]},"unreferenced job")
    legacy={"engine.test.mjs","workbench-browser.py","browser-regression.py","library-browser.py","assumptions-browser.py","document-import.py","public-origin.py"}
    require(legacy<=scripts,"missing legacy suites")
    return cases,jobs


class TestServer(ThreadingHTTPServer):
    request_queue_size=128


class Static(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map,".mjs":"text/javascript"}

    def log_message(self,*args):
        pass


def stop_job(proc):
    # The native bridge deliberately creates a separate process group for its converter.
    # Include any descendants in those groups when a release run itself is interrupted.
    table=subprocess.check_output(["ps","-axo","pid=,ppid="],text=True)
    children={}
    for line in table.splitlines():
        pid,parent=map(int,line.split())
        children.setdefault(parent,[]).append(pid)
    pending=[proc.pid]
    groups={proc.pid}
    while pending:
        parent=pending.pop()
        for child in children.get(parent,[]):
            pending.append(child)
            try:
                groups.add(os.getpgid(child))
            except ProcessLookupError:
                pass
    for sig in (signal.SIGTERM,signal.SIGKILL):
        for group in groups:
            try:
                os.killpg(group,sig)
            except ProcessLookupError:
                pass
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            continue


def run_job(name,argv,env,logfile):
    start=monotonic()
    tool=env.get("THESISLAB_TEST_NODE","node") if argv[0]=="node" else sys.executable
    args=[tool]+[str(HERE/s) if s.endswith((".py",".mjs")) else s for s in argv[1:]]
    print("RUN",name,*args,flush=True)
    try:
        with logfile.open("w") as stream:
            proc=subprocess.Popen(args,cwd=ROOT,env=env,stdout=stream,stderr=subprocess.STDOUT,start_new_session=True)
            try:
                code=proc.wait(timeout=900)
            finally:
                if proc.poll() is None:
                    stop_job(proc)
        output=logfile.read_text(errors="replace")
    except (OSError,subprocess.TimeoutExpired) as exc:
        code,output=1,str(exc)
    print(output,flush=True)
    elapsed=monotonic()-start
    print(f"END {name} exit={code} seconds={elapsed:.2f}",flush=True)
    return code,output,elapsed


def main():
    parser=argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--case",choices=REQUIRED)
    group.add_argument("--all",action="store_true")
    args=parser.parse_args()
    try:
        cases,jobs=catalog()
    except (ValueError,TypeError,KeyError,OSError) as exc:
        parser.exit(2,"Invalid regression manifest: "+str(exc)+"\n")
    chosen=list(cases) if args.all else [args.case]
    names=list(dict.fromkeys(j for id in chosen for j in cases[id][0]["jobs"]))
    start=monotonic()
    env=dict(os.environ,PYTHONDONTWRITEBYTECODE="1",PYTHONUNBUFFERED="1")
    if sys.flags.optimize:
        parser.exit(2,"Python assertions must be enabled\n")
    mimetypes.init()
    server=TestServer(("127.0.0.1",0),partial(Static,directory=str(ROOT/"app")))
    env["THESISLAB_TEST_URL"]=f"http://127.0.0.1:{server.server_port}/"
    thread=Thread(target=server.serve_forever,daemon=True)
    thread.start()
    results={}
    try:
        with TemporaryDirectory(prefix="thesislab-regression-") as tmp:
            env["TMPDIR"]=tmp
            print("isolated static service",env["THESISLAB_TEST_URL"],"temporary directory",tmp,flush=True)
            for name in names:
                results[name]=run_job(name,jobs[name],env,Path(tmp)/(name+".log"))
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    counts=dict(PASS=0,FAIL=0,SKIP=0)
    for id in chosen:
        spec,checks=cases[id]
        state="PASS"
        problems=[]
        for job,markers in checks.items():
            code,output,_=results[job]
            if code==77:
                state="SKIP" if state!="FAIL" else state
                problems.append(job+" skipped")
            elif code or any(m not in output for m in markers):
                state="FAIL"
                problems.append(job+" exit="+str(code)+" missing="+str([m for m in markers if m not in output]))
        counts[state]+=1
        duration=sum(results[j][2] for j in checks)
        print(f"{state} {id} {duration:.2f}s [{', '.join(spec['jobs'])}] {' '.join(problems)}")
    print(f"Summary pass={counts['PASS']} fail={counts['FAIL']} skip={counts['SKIP']} elapsed={monotonic()-start:.2f}s")
    return int(counts["FAIL"]+counts["SKIP"]>0)


if __name__=="__main__":
    def interrupt(signum,frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt)
    sys.exit(main())
