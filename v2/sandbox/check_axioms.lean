import Lean

/-!
Programmatic `#print axioms` auditor for cLEANsheet v2 clean-room Lean 4 builds.

Ported from `ANRGUSC/lean-engineering-study/sandbox/check_axioms.lean`.
Intended to be concatenated after `import <RootModule>` lines inside an ephemeral
driver file and executed via `lake env lean <driver.lean>` inside a `--network=none`
container. Uses Lean's built-in `Lean.collectAxioms` (the exact kernel dependency
collector invoked by `#print axioms`) across every theorem declaration defined in
the target project's own modules, emitting a single JSON summary line prefixed with
`SANDBOX_AXIOMS_JSON:`.
-/

namespace SandboxAxiomAudit

open Lean

private def jsonEscape (s : String) : String :=
  let s := s.replace "\\" "\\\\"
  let s := s.replace "\"" "\\\""
  let s := s.replace "\n" "\\n"
  let s := s.replace "\r" "\\r"
  let s := s.replace "\t" "\\t"
  s

private def jsonStr (s : String) : String :=
  "\"" ++ jsonEscape s ++ "\""

private def jsonStrArray (xs : List String) : String :=
  "[" ++ String.intercalate "," (xs.map jsonStr) ++ "]"

private def isStandardAxiom (n : Name) : Bool :=
  n == `propext || n == `Classical.choice || n == `Quot.sound

private def defaultValueHeads : List Name :=
  [ `HDiv.hDiv, `Inv.inv, `Ring.inverse, `Matrix.inv,
    `HSub.hSub, `Nat.sub, `Nat.pred,
    `Real.log, `Real.logb, `Real.sqrt,
    `ENNReal.toReal, `ENNReal.toNNReal, `ENNReal.ofReal,
    `InfSet.sInf, `SupSet.sSup, `iInf, `iSup,
    `Filter.limUnder, `limUnder, `tsum,
    `MeasureTheory.integral, `intervalIntegral, `MeasureTheory.condExp,
    `deriv, `derivWithin, `fderiv, `fderivWithin,
    `Function.invFun ]

private def isDefaultValueHead (n : Name) : Bool :=
  defaultValueHeads.any (· == n)

private partial def isNonzeroNumeral : Expr → Bool
  | .mdata _ e => isNonzeroNumeral e
  | .lit (.natVal n) => n != 0
  | e => e.isAppOfArity `OfNat.ofNat 3 && isNonzeroNumeral e.appFn!.appArg!

private partial def exprHeadConstName : Expr → Option Name
  | .mdata _ e => exprHeadConstName e
  | .const n _ => some n
  | .app f _ => exprHeadConstName f
  | _ => none

private def exprTypeLabel (e? : Option Expr) : String :=
  match e?.bind exprHeadConstName with
  | some n => n.toString
  | none => ""

/-- Walks a compiled Lean `Expr` collecting default-value / totalization operations
    (ported from Proof Atlas's `proofAtlasDefaults`, excluding division/inversion by nonzero numerals). -/
private partial def collectDefaultHazards (e : Expr) (acc : Array (String × String)) :
    Array (String × String) :=
  match e with
  | .app .. =>
    let f := e.getAppFn
    let args := e.getAppArgs
    let acc := if f.isConst then acc else collectDefaultHazards f acc
    let acc := args.foldl (fun a arg => collectDefaultHazards arg a) acc
    match f with
    | .const n _ =>
      if !isDefaultValueHead n then acc
      else if n == `HSub.hSub then
        if exprTypeLabel args[0]? == "Nat" then acc.push (n.toString, "Nat") else acc
      else if n == `HDiv.hDiv then
        let denom? := args[5]?
        if denom?.any isNonzeroNumeral then acc
        else acc.push (n.toString, exprTypeLabel args[0]?)
      else if n == `Inv.inv then
        let arg? := args[2]?
        if arg?.any isNonzeroNumeral then acc
        else acc.push (n.toString, exprTypeLabel args[0]?)
      else
        acc.push (n.toString, "")
    | _ => acc
  | .const n _ =>
    if isDefaultValueHead n && n != `HSub.hSub then acc.push (n.toString, "") else acc
  | .lam _ t b _ => collectDefaultHazards b (collectDefaultHazards t acc)
  | .forallE _ t b _ => collectDefaultHazards b (collectDefaultHazards t acc)
  | .letE _ t v b _ =>
    collectDefaultHazards b (collectDefaultHazards v (collectDefaultHazards t acc))
  | .mdata _ inner => collectDefaultHazards inner acc
  | .proj _ _ inner => collectDefaultHazards inner acc
  | _ => acc

private def jsonHazardSample (decl construct ty : String) : String :=
  let tyPart := if ty.isEmpty then "" else ",\"type\":" ++ jsonStr ty
  "{\"decl\":" ++ jsonStr decl ++ ",\"construct\":" ++ jsonStr construct ++ tyPart ++ "}"

private def jsonCountMap (xs : List (String × Nat)) : String :=
  let parts := xs.map fun (k, v) => jsonStr k ++ ":" ++ toString v
  "{" ++ String.intercalate "," parts ++ "}"

private def incCount (xs : List (String × Nat)) (k : String) : List (String × Nat) :=
  match xs with
  | [] => [(k, 1)]
  | (k', v) :: rest => if k' == k then (k', v + 1) :: rest else (k', v) :: incCount rest k

private def isTargetModule (prefixes : List String) (modName : Name) : Bool :=
  let s := modName.toString
  prefixes.any fun p => s == p || s.startsWith (p ++ ".")

private def isUserTheoremName (n : Name) : Bool :=
  if n.isInternal then false
  else
    let s := n.toString
    !(s.startsWith "_private.") &&
    !(s.startsWith "SandboxAxiomAudit.") &&
    !(s.endsWith "._proof_1") &&
    !(s.endsWith "._proof_2") &&
    !(s.endsWith "._proof_3") &&
    !(s.endsWith ".eq_1") &&
    !(s.endsWith ".eq_2") &&
    !(s.endsWith ".eq_def") &&
    !(s.endsWith ".inj") &&
    !(s.endsWith ".injEq") &&
    !(s.endsWith ".sizeOf_spec") &&
    !(s.endsWith ".brecOn") &&
    !(s.endsWith ".recOn") &&
    !(s.endsWith ".casesOn") &&
    !(s.endsWith ".noConfusion") &&
    !(s.endsWith ".noConfusionType") &&
    !(s.endsWith ".below") &&
    !(s.endsWith ".ibelow")

/-- Collect transitive axioms for all theorems belonging to modules matching `prefixes`. -/
def runAudit (prefixes : List String) (maxSample : Nat := 60) : CoreM Unit := do
  let env ← getEnv
  let modNames := env.header.moduleNames
  let mut targetModIdxs : Array Nat := #[]
  for i in [:modNames.size] do
    if isTargetModule prefixes modNames[i]! then
      targetModIdxs := targetModIdxs.push i

  let mut thmNames : Array Name := #[]
  let mut stmtDeclNames : Array Name := #[]
  -- Check imported declarations belonging to target modules
  for idx in targetModIdxs do
    if h : idx < env.header.moduleData.size then
      let mdata := env.header.moduleData[idx]
      for i in [:mdata.constNames.size] do
        let nm := mdata.constNames[i]!
        if isUserTheoremName nm then
          if let some ci := env.find? nm then
            match ci with
            | ConstantInfo.thmInfo _ =>
              thmNames := thmNames.push nm
              stmtDeclNames := stmtDeclNames.push nm
            | ConstantInfo.defnInfo _ =>
              stmtDeclNames := stmtDeclNames.push nm
            | ConstantInfo.opaqueInfo _ =>
              stmtDeclNames := stmtDeclNames.push nm
            | _ => pure ()

  -- Also check declarations in the current file (for single-file `lean` checks without imports)
  if prefixes.contains "__LOCAL__" then
    for (nm, ci) in env.constants.map₂.toList do
      if isUserTheoremName nm then
        match ci with
        | ConstantInfo.thmInfo _ =>
          thmNames := thmNames.push nm
          stmtDeclNames := stmtDeclNames.push nm
        | ConstantInfo.defnInfo _ =>
          stmtDeclNames := stmtDeclNames.push nm
        | ConstantInfo.opaqueInfo _ =>
          stmtDeclNames := stmtDeclNames.push nm
        | _ => pure ()

  -- Kernel-typed default-value / totalization hazard scan across statements (theorem types)
  -- and definitions (def types + bodies), never inspecting theorem proof terms.
  let mut totalHazards : Nat := 0
  let mut hazardCounts : List (String × Nat) := []
  let mut hazardSamples : List (String × String × String) := []
  for nm in stmtDeclNames do
    if let some ci := env.find? nm then
      let rawHits : Array (String × String) :=
        match ci with
        | ConstantInfo.thmInfo v => collectDefaultHazards v.type #[]
        | ConstantInfo.defnInfo v =>
          collectDefaultHazards v.value (collectDefaultHazards v.type #[])
        | ConstantInfo.opaqueInfo v => collectDefaultHazards v.type #[]
        | _ => #[]
      let mut seenLocal : List (String × String) := []
      for (c, ty) in rawHits do
        if !seenLocal.any (fun (c', ty') => c' == c && ty' == ty) then
          seenLocal := (c, ty) :: seenLocal
          totalHazards := totalHazards + 1
          hazardCounts := incCount hazardCounts c
          if hazardSamples.length < 40 then
            hazardSamples := hazardSamples ++ [(nm.toString, c, ty)]

  let mut totalTheorems : Nat := 0
  let mut stdAxiomsSet : List String := []
  let mut nonStdAxiomsSet : List String := []
  let mut sorryDetected : Bool := false
  let mut ofReduceBoolDetected : Bool := false
  let mut trustCompilerDetected : Bool := false
  let mut nonStdEntries : List (String × List String) := []
  let mut sampleEntries : List (String × List String) := []

  for nm in thmNames do
    totalTheorems := totalTheorems + 1
    let axs ← Lean.collectAxioms nm
    let axStrs := axs.toList.map Name.toString
    let mut hasNonStd := false
    for a in axs do
      let s := a.toString
      if isStandardAxiom a then
        if !stdAxiomsSet.contains s then
          stdAxiomsSet := stdAxiomsSet ++ [s]
      else
        hasNonStd := true
        if !nonStdAxiomsSet.contains s then
          nonStdAxiomsSet := nonStdAxiomsSet ++ [s]
        if a == `sorryAx || s == "sorryAx" then
          sorryDetected := true
        if a == `Lean.ofReduceBool || s == "Lean.ofReduceBool" ||
           a == `Lean.ofReduceNat || s == "Lean.ofReduceNat" then
          ofReduceBoolDetected := true
        if a == `Lean.trustCompiler || s == "Lean.trustCompiler" then
          trustCompilerDetected := true
    if hasNonStd then
      if nonStdEntries.length < 100 then
        nonStdEntries := nonStdEntries ++ [(nm.toString, axStrs)]
    else if sampleEntries.length < maxSample then
      sampleEntries := sampleEntries ++ [(nm.toString, axStrs)]

  let allEntries := nonStdEntries ++ sampleEntries
  let mapParts := allEntries.map fun (k, vs) => jsonStr k ++ ":" ++ jsonStrArray vs
  let mapJson := "{" ++ String.intercalate "," mapParts ++ "}"
  let hazardSampleParts := hazardSamples.map fun (d, c, ty) => jsonHazardSample d c ty
  let hazardSampleJson := "[" ++ String.intercalate "," hazardSampleParts ++ "]"
  let out :=
    "{"
    ++ "\"target_modules_count\":" ++ toString targetModIdxs.size ++ ","
    ++ "\"total_theorems_checked\":" ++ toString totalTheorems ++ ","
    ++ "\"standard_axioms_used\":" ++ jsonStrArray stdAxiomsSet ++ ","
    ++ "\"nonstandard_axioms_detected\":" ++ jsonStrArray nonStdAxiomsSet ++ ","
    ++ "\"sorry_ax_detected\":" ++ (if sorryDetected then "true" else "false") ++ ","
    ++ "\"of_reduce_bool_detected\":" ++ (if ofReduceBoolDetected then "true" else "false") ++ ","
    ++ "\"trust_compiler_detected\":" ++ (if trustCompilerDetected then "true" else "false") ++ ","
    ++ "\"nonstandard_theorem_count\":" ++ toString nonStdEntries.length ++ ","
    ++ "\"axioms_by_theorem\":" ++ mapJson ++ ","
    ++ "\"totalization_hazards_count\":" ++ toString totalHazards ++ ","
    ++ "\"totalization_hazards_by_construct\":" ++ jsonCountMap hazardCounts ++ ","
    ++ "\"totalization_hazards_sample\":" ++ hazardSampleJson
    ++ "}"
  IO.println ("SANDBOX_AXIOMS_JSON:" ++ out)

end SandboxAxiomAudit
