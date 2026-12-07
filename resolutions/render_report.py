"""Render the archived cLEANsheet JSON as a static, offline reading edition."""
from html import escape
from itertools import groupby
import json
from pathlib import Path
import re
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
IAS = 'https://www.math.ias.edu/~bhatt/resolutions/index.html'
MIRROR = 'https://github.com/CBirkbeck/resolutionOfSingularities/tree/f9d0f3ea45aac15c4ff1b89bf742a005a3d52b92'
TOOL = 'https://github.com/ANRGUSC/cLEANsheet/tree/2c19cd4591876f014e03d9b95991976de56ff287'
CSS = """
:root{color-scheme:light;--ink:#172d2b;--muted:#4e605d;--line:#c8d2cc;--paper:#fafaf6;--green:#145c52}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:1rem}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.58 'Segoe UI',Arial,sans-serif}
header,footer,main{width:min(100% - 2.4rem,1050px);margin:auto}
header{padding:2rem 0 .85rem;border-bottom:1px solid var(--ink);display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
header strong{font-size:1.1rem}nav{display:flex;gap:1.25rem;flex-wrap:wrap}
a{color:var(--green);text-underline-offset:.2em;overflow-wrap:anywhere}a:hover{color:#923f17}
h1,h2,h3{font-family:Georgia,'Times New Roman',serif;font-weight:normal;line-height:1.12;text-wrap:balance}
h1{font-size:clamp(2.7rem,6.5vw,5rem);margin:1rem 0}h2{font-size:clamp(1.9rem,4vw,2.8rem);margin:0 0 1rem}
h3{font-size:1.45rem;margin:1.4rem 0 .45rem}.lead{font:1.23rem/1.52 Georgia,serif;max-width:52rem}
.eyebrow{font-size:.79rem;letter-spacing:.065em;text-transform:uppercase;color:var(--muted);font-weight:650}
.hero{padding:2.7rem 0 1.4rem}.section{padding:2.2rem 0;border-top:1px solid var(--line)}p{max-width:83ch}
.numbers{display:grid;grid-template-columns:repeat(4,1fr);border-block:1px solid var(--line);margin:1.5rem 0 0}
.number{padding:.9rem 1rem .9rem 0}.number b{display:block;font:clamp(1.5rem,3vw,2.3rem)/1.25 Georgia,serif}
.number small,.note{color:var(--muted)}.callout{padding:1rem 1.2rem;border-left:4px solid #a46b36;background:#f3eee4}
details{border-top:1px solid var(--line);padding:.65rem 0}summary{cursor:pointer;overflow-wrap:anywhere}summary:focus-visible,a:focus-visible{outline:3px solid #bf822d;outline-offset:3px}
.cat>summary,.fix>summary{padding:.4rem 0;font-weight:600}.cat>summary{font-size:1.1rem}.status{display:inline-block;font-size:.78rem;font-weight:650;padding:.1rem .5rem;border-radius:4px;margin-right:.45rem}
.pass,.info{color:#16564b;background:#e1efe7}.warn,.p1,.p2{color:#6d430b;background:#f9ebcc}.fail,.p0{color:#803721;background:#f7e2d8}
table{border-collapse:collapse;width:100%;font-size:.94rem;margin:.7rem 0 1.1rem}th,td{padding:.48rem .65rem;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:anywhere}th{color:var(--muted);font-weight:600}
ul{padding-left:1.25rem}li{margin:.35rem 0}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.4rem}
.finding{border-left:2px solid var(--line);padding-left:1rem;margin:1rem 0}.finding p{margin:.35rem 0}
code,pre{font-family:Consolas,monospace;font-size:.91em;overflow-wrap:anywhere}pre{background:#edf1ec;padding:.75rem;white-space:pre-wrap;line-height:1.45}
.lesson{padding:1rem 0;border-top:1px solid var(--line)}.lesson h3{margin:.4rem 0}.lesson p{margin:.45rem 0}
footer{border-top:1px solid var(--ink);padding:1.1rem 0 2.6rem;color:var(--muted)}
@media(max-width:680px){.grid{grid-template-columns:1fr;gap:.25rem}.numbers{grid-template-columns:repeat(2,1fr)}.hero{padding-top:1.4rem}.section{padding:1.5rem 0}}
@media print{body{background:white}header nav,button{display:none}.hero,.section{padding:.75rem 0}details{break-inside:avoid}h1{font-size:2.4rem}}
"""

def read(name):
    return json.loads((ROOT / name).read_text(encoding='utf-8'))

def esc(value):
    return escape(str(value), quote=True)

def inline(value):
    return re.sub(r'`([^`]+)`', r'<code>\1</code>', esc(value))

def link(href, label):
    return f'<a href="{esc(href)}">{esc(label)}</a>'

def mdlist(items):
    return '<ul>'+''.join(f'<li>{inline(x)}</li>' for x in items)+'</ul>'

def table(headers, rows):
    return ('<table><thead><tr>'+''.join(f'<th scope="col">{esc(x)}</th>' for x in headers)
            +'</tr></thead><tbody>'+''.join('<tr>'+''.join(f'<td>{x}</td>' for x in row)+'</tr>' for row in rows)+'</tbody></table>')

def val(x):
    if isinstance(x,bool): return 'Yes' if x else 'No'
    if x is None: return '—'
    if isinstance(x,(int,float)): return f'{x:,}'
    return esc(x)

def status(value):
    return f'<span class="status {esc(value.lower())}">{esc(value)}</span>'

def evidence(item):
    path=item.get('path')
    if not path: return ''
    loc=path+(f" · line {item['line']}" if item.get('line') else '')
    return link('Resolution/'+quote(path),loc)

def finding(f):
    out='<div class="finding"><p>'+status(f['severity'].capitalize())+' '+inline(f['message'])+'</p>'
    if f.get('path'): out+='<p>'+evidence(f)+'</p>'
    if f.get('snippet'): out+='<pre>'+esc(f['snippet'])+'</pre>'
    if f.get('line') and f.get('path','').endswith('.lean'):
        path=ROOT/'Resolution'/f['path']
        if path.is_file():
            lines=path.read_text(encoding='utf-8').splitlines()
            n=f['line']
            excerpt='\n'.join(f'{i:>5}  {lines[i-1]}' for i in range(max(1,n-2),min(len(lines),n+2)+1))
            out+='<details><summary>Read nearby source lines</summary><pre>'+esc(excerpt)+'</pre></details>'
    return out+'</div>'

def category(c):
    fs=c['findings']
    out=f'<details class="cat" id="category-{c["id"]}"><summary>{status(c["status"])} {esc(c["title"])} · {len(fs):,} findings</summary>'
    for rule, group in groupby(sorted(fs,key=lambda x:(dict(fail=0,warn=1,info=2).get(x['severity'],3),x['ruleId'])),key=lambda x:x['ruleId']):
        hits=list(group)
        if len(hits)>3:
            out+=f'<details><summary>{esc(rule)} · {len(hits):,} matches</summary>'+''.join(map(finding,hits))+'</details>'
        else: out+=''.join(map(finding,hits))
    if not fs: out+='<p>No findings in this category.</p>'
    return out+'<details><summary>All category metrics</summary>'+table(['cLEANsheet metric','Value'],[(f'<code>{esc(k)}</code>',val(v)) for k,v in c['metrics'].items()])+'</details></details>'

def remediation(r):
    out=f'<details class="fix"><summary>{status(r["priority"])} {esc(r["title"])}</summary><p>{inline(r["summary"])}</p>'
    if r.get('affectedLocations'):
        out+='<details><summary>Reported locations</summary><ul>'+''.join('<li>'+evidence(i)+'</li>' for i in r['affectedLocations'])+'</ul></details>'
    t=r.get('template')
    if t: out+='<details><summary>Suggested template'+(' · '+esc(t['filename']) if t.get('filename') else '')+'</summary><pre>'+esc(t['content'])+'</pre></details>'
    return out+'</details>'

def page(title,body):
    return f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} | cLEANsheet</title><style>{CSS}</style></head><body>
<header><strong>cLEANsheet / Resolutions</strong><nav aria-label="Report navigation"><a href="index.html">Scorecard</a><a href="lessons.html">Lessons log</a><a href="index.html#files">Files</a><a href="cleansheet.json">Raw JSON</a></nav></header>
<main>{body}</main><footer>Resolutions · Local static audit · cLEANsheet {esc(report['toolVersion'])}</footer></body></html>'''

def section(id_,title,body):
    return f'<section class="section" id="{id_}"><h2>{esc(title)}</h2>{body}</section>'

def lesson(title,observation,change,test):
    return f'<article class="lesson"><h3>{esc(title)}</h3><p>{inline(observation)}</p><p><b>Candidate change.</b> {inline(change)}</p><p><b>Acceptance test.</b> {inline(test)}</p></article>'

raw=read('cleansheet.json')
report=raw['report']; gate=raw['preGate']; s=report['summary']; cats=report['categories']
inv=read('inventory.json'); archives=read('downloads/source-archives.json')
assert s['ownedLeanFiles']==inv['leanFiles'] and s['ownedLoc']==inv['nonemptyLeanLines']
details=read('reading-notes.json')
stats=[(s['ownedLeanFiles'],'Lean files'),(s['ownedLoc'],'Nonblank Lean lines'),(s['theoremCount'],'Theorem / lemma declarations'),(s['defCount'],'Definitions and type declarations')]
hero=f'<section class="hero"><div class="eyebrow">Static audit · {esc(report["generatedAt"][:10])} UTC</div><h1>Resolution of singularities</h1><p class="lead"><strong>{esc(s["badgeLabel"])}</strong>. {inline(details["summary"])}</p><div class="numbers">'+''.join(f'<div class="number"><b>{x:,}</b><small>{esc(label)}</small></div>' for x,label in stats)+'</div></section>'
body=hero+section('verdict','What drove the verdict',mdlist(s.get('decisionReasons',[]))+'<p>'+inline(details['reading'])+'</p><div class="callout"><b>Kernel verification did not run.</b>'+mdlist(gate['reasons'])+'</div>')
body+=section('findings','Findings by category','<p>Open a category to read its findings, source locations, and metrics.</p>'+''.join(map(category,cats)))
body+=section('fixes','Suggested changes', '<p>These suggestions and templates are cLEANsheet output. The generated axiom script names five sample lemmas. The lessons log examines its choice of targets.</p>'+''.join(map(remediation,report['remediation'])))
packages=table(['Source directory','Lean files','Nonblank lines'],[(esc(k),f'{v:,}',f'{inv["moduleNonemptyLines"][k]:,}') for k,v in inv['modules'].items()])
filetable=table(['Original archive','Files','Bytes'],[(link('downloads/'+x['file'],x['file']),f'{x["members"]:,}',f'{x["size"]:,}') for x in archives])
pdfs='<ul>'+''.join('<li>'+link('downloads/'+x['name'],x['name'])+f' · {x["pages"]} pages</li>' for x in inv['pdfs'])+'</ul>'
body+=section('files','Sources and downloads','<p>The five PDFs came directly from IAS. The eight archives came from the pinned public mirror after IAS returned HTTP 403 for the archives. Each archive matched the mirror’s recorded SHA-256 digest, byte count, and member count. '+link(IAS,'IAS announcement')+' · '+link(MIRROR+'/imports','Original archives on the mirror')+'</p><div class="grid"><div><h3>Source archives</h3>'+filetable+'</div><div><h3>Companion PDFs</h3><p>IAS describes these as LLM-generated expositions. The scorecard covers the Lean project.</p>'+pdfs+'</div></div><details><summary>Extracted project and integrity records</summary><p>'+link('Resolution/','Extracted project')+' · '+link('downloads/source-archives.json','Archive checksums')+' · '+link('inventory.json','File inventory and PDF checksums')+'</p>'+packages+'</details>')
body+=section('method','How this run was made',f'<p>cLEANsheet {esc(report["toolVersion"])}, revision <code>2c19cd45</code>, rubric {esc(report["rubricVersion"])}. The CLI scanned the extracted Lake package. A local copy of the CLI raised the per-file read limit from 1,500,000 to 1,514,696 bytes to include <code>LogChartProperties.lean</code>. All scanner and grading rules came from the pinned revision. '+link(TOOL,'Auditor source')+'</p><p>The extracted Lean files contain '+f'{inv["physicalLeanLines"]:,} physical lines. An independent count from the archives matched cLEANsheet’s {s["ownedLoc"]:,} nonblank lines and {s["ownedLeanFiles"]:,} Lean files.</p><p>'+link('lessons.html','Read the lessons and proposed cLEANsheet enhancements')+'</p>')
(ROOT/'index.html').write_text(page('Resolution of singularities',body),encoding='utf-8')
log='<section class="hero"><div class="eyebrow">Audit follow-up</div><h1>Lessons from the Resolutions audit</h1><p class="lead">Engineering decisions for cLEANsheet, grounded in the archive intake, source scan, and verification gate.</p></section>'
for group in details['lessons']:
    log+=section(group['id'],group['title'],''.join(lesson(*x) for x in group['entries']))
log+=section('evidence','Run evidence','<p>'+link('index.html','Readable scorecard')+' · '+link('cleansheet.json','Raw cLEANsheet output')+' · '+link('inventory.json','Independent file counts')+' · '+link('coverage-boundary.json','Two-file read-limit experiment')+' · '+link('snapshot-identity.json','Local snapshot identity experiment')+' · '+link('run-resources.json','Local run measurements')+' · '+link('downloads/source-archives.json','Archive manifest')+' · '+link(TOOL,'Pinned cLEANsheet source')+'</p><p>'+link('Resolution/Desingularization/Main.lean','Main resolution theorems')+' · '+link('Resolution/Desingularization/AlgebraicIndependence/AdjoinAlgebraicIndependent.lean','Sample lemma in the generated audit')+' · '+link('Resolution/Desingularization/LogResolution/ExistenceOfResolution/FunctorialResolution/MovesOverBase/ChartConditions.lean','Totalization review example')+'</p>')
(ROOT/'lessons.html').write_text(page('Lessons from the Resolutions audit',log),encoding='utf-8')
