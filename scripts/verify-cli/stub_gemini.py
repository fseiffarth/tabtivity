#!/usr/bin/env python3
# Stub Gemini endpoint on loopback (streamGenerateContent SSE): every request
# answers "stub answer done". Point a CLI at it with GOOGLE_GEMINI_BASE_URL.
#   stub_gemini.py <port> <log.jsonl>
# A user turn holding `STUB:CALL <tool> <json>` makes the model call that tool
# once (a functionCall part), then answer "stub answer done" once the tool's
# result comes back. `STUB:PAR <tool> <json> ;; <tool> <json> …` makes one
# response carry all of those calls. Each request's log line lists the tools offered.
# `STUB:FAIL` in the last user text answers HTTP 500 instead (a turn that
# ends in an error), `STUB:FAIL <status>` that status (429 a
# RESOURCE_EXHAUSTED quota answer); `STUB_FAIL_BODY=<file>` replaces the
# answer's `error` object with that file's; `STUB:SLOW <secs>` waits that long before answering (a
# turn to interrupt). Every `STUBMARK-<WORD>` anywhere in a request is logged
# as `marks`, to see what a hook injected into the model's context.
# `STUB:HOLD <secs>` beside a `STUB:CALL` waits that long before answering the
# tool's result (to capture a screen mid-turn, such as agy's step checklist).
# With `STUB_DECLS=<file>` set, the first request's tool declarations
# (names, descriptions, parameter schemas) are written there as JSON.
import json,os,re,sys,time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
port=int(sys.argv[1]); log=open(sys.argv[2],'a',buffering=1)
def tools(req):
    return [d.get('name') for t in req.get('tools') or [] for d in t.get('functionDeclarations') or t.get('function_declarations') or []]
def call(req):
    """The tool call a `STUB:CALL` in the current user turn asks for, unless a tool already answered.
    The turn is every content after the last model one: agy's `-p` puts a
    `<SYSTEM_MESSAGE>` item after the prompt, so the prompt is not always last."""
    for c in reversed(req.get('contents') or []):
        if c.get('role')=='model': return None
        parts=[p for p in c.get('parts') or [] if isinstance(p,dict)]
        if any('functionResponse' in p or 'function_response' in p for p in parts): return None
        said=' '.join(p.get('text','') for p in parts)
        if 'STUB:PAR ' in said:
            calls=[]
            for m in re.finditer(r'(?:STUB:PAR| ;;)\s+(\S+)\s+(?=\{)',said):
                try: calls.append({'name':m.group(1),'args':json.JSONDecoder().raw_decode(said,m.end())[0]})
                except ValueError: return None
            return calls or None
        m=re.search(r'STUB:CALL (\S+) (\{.*\})',said,re.S)
        if not m: continue
        try: return {'name':m.group(1),'args':json.loads(m.group(2))}
        except ValueError: return None
    return None
def hold(req):
    """Seconds a `STUB:HOLD` in the turn asks for, when the last content answers a tool."""
    contents=[c for c in req.get('contents') or [] if isinstance(c,dict)]
    if not contents or not any('functionResponse' in p or 'function_response' in p for p in contents[-1].get('parts') or [] if isinstance(p,dict)):
        return 0
    for c in reversed(contents):
        if c.get('role')=='model': continue
        m=re.search(r'STUB:HOLD (\d+)',' '.join(p.get('text','') for p in c.get('parts') or [] if isinstance(p,dict)))
        if m: return int(m.group(1))
    return 0
DECLS=os.environ.get('STUB_DECLS')
FAIL_BODY=os.environ.get('STUB_FAIL_BODY')
FAIL_STATUS={400:'INVALID_ARGUMENT',403:'PERMISSION_DENIED',429:'RESOURCE_EXHAUSTED',500:'INTERNAL',503:'UNAVAILABLE'}
# The Gemini API's own wording for these (a 429 is its quota/rate answer).
FAIL_MESSAGE={429:'Resource has been exhausted (e.g. check quota).',503:'The model is overloaded. Please try again later.'}
def last_text(req):
    contents=req.get('contents') or []
    if not contents: return ''
    return ' '.join(p.get('text','') for p in contents[-1].get('parts') or [] if isinstance(p,dict))
class H(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*a): pass
    def do_GET(self):
        log.write(json.dumps({'GET':self.path})+'\n'); b=b'{}'; self.send_response(200); self.send_header('content-length','2'); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        body=self.rfile.read(int(self.headers.get('content-length',0)) or 0)
        try: req=json.loads(body or b'{}')
        except ValueError: req={}
        fc=call(req) if isinstance(req,dict) else None
        text=last_text(req) if isinstance(req,dict) else ''
        marks=sorted(set(re.findall(r'STUBMARK-[A-Z0-9-]+',body.decode('utf-8','replace'))))
        log.write(json.dumps({'POST':self.path,'n':len(body),'tools':tools(req) if isinstance(req,dict) else [],'call':fc,'marks':marks})+'\n')
        global DECLS
        if DECLS and isinstance(req,dict) and req.get('tools'):
            with open(DECLS,'w') as f: json.dump(req['tools'],f,indent=1)
            DECLS=None
        if isinstance(req,dict) and not fc and hold(req): time.sleep(hold(req))
        fail=re.search(r'STUB:FAIL(?: (\d{3}))?',text)
        if fail and not fc:
            code=int(fail.group(1) or 500)
            status=FAIL_STATUS.get(code,'UNKNOWN')
            err={'code':code,'message':'stub failure' if code==500 else FAIL_MESSAGE.get(code,'stub failure'),'status':status}
            if FAIL_BODY:
                try: err=json.load(open(FAIL_BODY))['error']
                except (OSError,ValueError,KeyError,TypeError): pass
            b=json.dumps({'error':err}).encode()
            self.send_response(code); self.send_header('content-type','application/json'); self.send_header('content-length',str(len(b))); self.end_headers(); self.wfile.write(b)
            return
        slow=re.search(r'STUB:SLOW (\d+)',text)
        if slow and not fc: time.sleep(int(slow.group(1)))
        self.send_response(200); self.send_header('content-type','text/event-stream'); self.send_header('connection','close'); self.end_headers()
        if fc:
            o={'candidates':[{'content':{'role':'model','parts':[{'functionCall':c} for c in (fc if isinstance(fc,list) else [fc])]},'index':0,'finishReason':'STOP'}],
               'usageMetadata':{'promptTokenCount':10,'candidatesTokenCount':3,'totalTokenCount':13}}
            self.wfile.write(b'data: '+json.dumps(o).encode()+b'\r\n\r\n'); self.wfile.flush()
            self.close_connection=True
            return
        for i,w in enumerate(('stub ','answer ','done')):
            o={'candidates':[{'content':{'role':'model','parts':[{'text':w}]},'index':0}]}
            if i==2:
                o['candidates'][0]['finishReason']='STOP'; o['usageMetadata']={'promptTokenCount':10,'candidatesTokenCount':3,'totalTokenCount':13}
            self.wfile.write(b'data: '+json.dumps(o).encode()+b'\r\n\r\n'); self.wfile.flush(); time.sleep(0.05)
        self.close_connection=True
ThreadingHTTPServer(('127.0.0.1',port),H).serve_forever()
