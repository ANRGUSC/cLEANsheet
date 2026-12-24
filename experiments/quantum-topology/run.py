import subprocess,sys
checker,repo=sys.argv[1:]
import csv,json
def read(path):return list(csv.DictReader(open(repo+'/audit/'+path+'.csv')))
f=read("known-faults")
paths=set(r['file'] for r in f)
c=[r for r in read("9a-changed-declarations-all-items") if r['result']=='no fault found' and r['file'] in paths and r['declaration'] not in {x['declaration'] for x in f}]
import hashlib
for k,n in [('definition',64),('statement',32)]:
    eligible=[r for r in read('9a-changed-declarations-all-items') if r['kind']==k and r['result']=='no fault found' and r['file'] not in paths and r['declaration'] not in {x['declaration'] for x in f}]
    c+=sorted(eligible,key=lambda r:hashlib.sha256(r['declaration'].encode()).hexdigest())[:n]
files=sorted(paths|{r['file'] for r in c})
if checker == '--paths':
    for p in files:
        print('library/'+p)
    sys.exit(0)
data=json.loads(subprocess.check_output(['node','scan.mjs',checker,repo],input=json.dumps(files).encode()))
with open('results.csv','w') as o:
    w=csv.writer(o)
    w.writerow(['group','grade','file','declaration','match','line','through','hits'])
    for r in f+c:
        p,name=r['file'],r['declaration']
        d=data[p]
        ds=d['decls']
        found=[a for a,b in ds if b==name]
        match='exact'
        if not found:
            found=[a for a,b in ds if b.split('.')[-1]==name.split('.')[-1]]
            match='unique leaf'
        row=['release' if 'grade' in r else ('same file' if p in paths else 'other file'),r.get('grade',r.get('kind')),p,name]
        if len(found)!=1:
            w.writerow(row+['unresolved','','',''])
            continue
        a=found[0]
        b=min([l for l,_ in ds if l>a]+[d['lines']+1])-1
        w.writerow(row+[match,a,b,' '.join(k+'@'+str(l) for k,l in d['hits'] if a<=l<=b)])
print(len(files),'files',len(f+c),'rows')
