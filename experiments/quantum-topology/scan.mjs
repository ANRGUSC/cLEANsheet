import fs from 'node:fs'
import path from 'node:path'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
// Resolve Vite-style extensionless TypeScript imports without rewriting upstream files.
registerHooks({resolve(s,ctx,next){
  if (s.startsWith('.') && ctx.parentURL) {
    for(const ext of ['.ts','/index.ts']){
      const url=new URL(s+ext,ctx.parentURL)
      if(fs.existsSync(url))return next(url.href,ctx)
    }
  }
  return next(s,ctx)
}})
const [checker,repo]=process.argv.slice(2)
const core=f=>import(pathToFileURL(path.resolve(checker,'src/core',f)))
const {scanLeanCorpus}=await core('scanners/lean-files.ts')
const {stripLeanComments,scanTotalizationHazardsInFile,buildLineIndex}=await core('lexer/lean.ts')
function run(p,code){
  const scan=scanLeanCorpus({files:{[p]:code}},
    {ownedLeanPaths:[p],subdirPrefix:'',comparatorConfigPaths:[],readmePaths:[],excludedLeanFiles:[],hasChallengeFile:false,hasSolutionFile:false,hasBlueprintDir:false},
    {declaredLibRoots:['Canon'],ciSignals:[],comparatorSpecs:[],hasMathlibDep:true})
  const hits=[]
  for (const [key,v] of Object.entries({...scan.soundness,...scan.metaprog})){
    if(!Array.isArray(v)||['printAxiomsHits','collectAxiomsHits','benignNotationHits'].includes(key))continue
    for (const h of v)hits.push([key,h.line])
  }
  const clean=stripLeanComments(code)
  const hazards=scanTotalizationHazardsInFile(clean,code.split(/\r?\n/),buildLineIndex(clean),p,false)
  if(hazards.length!==scan.semantics.totalizationHazards.totalHits)throw Error(p)
  for(const h of hazards)hits.push([h.kind,h.line])
  return {hits,decls:[...new Map([...scan.declarations.values()].filter(Boolean).map(d=>[d.line,d.name])).entries()].sort((a,b)=>a[0]-b[0]),lines:clean.split('\n').length}
}
const sanity=run('Canon/Probe.lean','-- sorry\naxiom a : True\ntheorem b : True := by sorry\ndef d (a b : Nat) := a / b\n')
if(JSON.stringify(sanity.hits.sort())!==JSON.stringify([['customAxiomHits',2],['division',4],['sorryHits',3]]))throw Error(JSON.stringify(sanity))
const out={}
for(const p of JSON.parse(fs.readFileSync(0,'utf8')))out[p]=run(p,fs.readFileSync(path.join(repo,'library',p),'utf8'))
console.log(JSON.stringify(out))
