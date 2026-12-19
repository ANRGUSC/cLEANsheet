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

private def insertSortedStr (s : String) : List String → List String
  | [] => [s]
  | x :: xs =>
    if s == x then x :: xs
    else if s < x then s :: x :: xs
    else x :: insertSortedStr s xs

private def sortUniqueStrs (xs : List String) : List String :=
  xs.foldl (fun acc s => insertSortedStr s acc) []

private def isStandardAxiom (n : Name) : Bool :=
  n == `propext || n == `Classical.choice || n == `Quot.sound

private def axiomProfileLabel (totalTheorems : Nat) (stdAxioms nonStdAxioms : List String) : String :=
  if totalTheorems == 0 then
    ""
  else if !nonStdAxioms.isEmpty then
    "Non-standard axioms (" ++ String.intercalate ", " (sortUniqueStrs nonStdAxioms) ++ ")"
  else if stdAxioms.isEmpty then
    "Constructive (0 axioms)"
  else
    let ordered := sortUniqueStrs stdAxioms
    if ordered.contains "Classical.choice" then
      "Standard classical axioms (" ++ String.intercalate ", " ordered ++ ")"
    else
      "Standard Lean axioms (" ++ String.intercalate ", " ordered ++ ")"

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
    (ported from Proof Rosetta's `proofAtlasDefaults`, excluding division/inversion by nonzero numerals). -/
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

private def jsonNoncompSample (thm : String) (consts : List String) : String :=
  "{\"theorem\":" ++ jsonStr thm ++ ",\"constants\":" ++ jsonStrArray consts ++ "}"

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

private def isCompilerAuxPart (part : String) : Bool :=
  part.startsWith "_proof_" ||
  part.startsWith "match_" ||
  part.startsWith "_match_" ||
  part.startsWith "_cstage" ||
  part.startsWith "_closed_" ||
  part.startsWith "_aux_" ||
  part.startsWith "eq_" ||
  part == "_sunfold" ||
  part == "_rarg" ||
  part == "_boxed" ||
  part == "_uniq" ||
  part == "eq_def" ||
  part == "inj" ||
  part == "injEq" ||
  part == "sizeOf_spec" ||
  part == "brecOn" ||
  part == "recOn" ||
  part == "casesOn" ||
  part == "noConfusion" ||
  part == "noConfusionType" ||
  part == "ctorIdx" ||
  part == "below" ||
  part == "ibelow"

private def lastNamePart : Name → String
  | .str _ s => s
  | _ => ""

private def isUserDeclName (n : Name) : Bool :=
  if n.isInternal then false
  else
    let s := n.toString
    !(s.startsWith "SandboxAxiomAudit.") &&
    !(isCompilerAuxPart (lastNamePart n))

private def isUserTheoremName (n : Name) : Bool :=
  isUserDeclName n && !(n.toString.startsWith "_private.")

/-- Collects local `noncomputable` constants reachable from a theorem's statement (`type`)
    through local definitions, never inspecting theorem proof terms. -/
private def collectStatementNoncomputable
    (env : Environment)
    (localDecls : NameSet)
    (localNoncomp : NameSet)
    (thmType : Expr) : List String :=
  if localNoncomp.isEmpty then
    []
  else
    Id.run do
      let mut todo : Array Name := thmType.getUsedConstants
      let mut seen : NameSet := {}
      let mut found : List String := []
      while !todo.isEmpty do
        let c := todo.back!
        todo := todo.pop
        if seen.contains c then
          continue
        seen := seen.insert c
        if !localDecls.contains c then
          continue
        if localNoncomp.contains c then
          found := insertSortedStr c.toString found
        if let some ci := env.find? c then
          match ci with
          | ConstantInfo.defnInfo v =>
            todo := todo ++ v.type.getUsedConstants ++ v.value.getUsedConstants
          | ConstantInfo.opaqueInfo v =>
            todo := todo ++ v.type.getUsedConstants
          | ConstantInfo.thmInfo v =>
            -- Never walk proof bodies (`v.value`); only follow the statement type if referenced.
            todo := todo ++ v.type.getUsedConstants
          | ConstantInfo.inductInfo v =>
            todo := todo ++ v.type.getUsedConstants
          | _ => pure ()
      return found

/-- Collect transitive axioms for all theorems belonging to modules matching `prefixes`. -/
def runAudit (prefixes : List String) (maxSample : Nat := 60) : CoreM Unit := do
  let env ← getEnv
  let modNames := env.header.moduleNames
  let mut targetModIdxs : Array Nat := #[]
  for i in [:modNames.size] do
    if isTargetModule prefixes modNames[i]! then
      targetModIdxs := targetModIdxs.push i

  let mut thmNames : Array Name := #[]
  let mut theoremLocations : Array String := #[]
  let mut stmtDeclNames : Array Name := #[]
  let mut localDecls : NameSet := {}
  let mut localNoncomp : NameSet := {}
  -- Check imported declarations belonging to target modules
  for idx in targetModIdxs do
    if h : idx < env.header.moduleData.size then
      let mdata := env.header.moduleData[idx]
      for i in [:mdata.constNames.size] do
        let nm := mdata.constNames[i]!
        localDecls := localDecls.insert nm
        if isUserDeclName nm && Lean.isNoncomputable env nm then
          localNoncomp := localNoncomp.insert nm
        if isUserTheoremName nm then
          if let some ci := env.find? nm then
            match ci with
            | ConstantInfo.thmInfo _ =>
              thmNames := thmNames.push nm
              if theoremLocations.size < 512 then
                theoremLocations := theoremLocations.push
                  ("{\"name\":" ++ jsonStr nm.toString ++ ",\"module\":" ++ jsonStr modNames[idx]!.toString ++ "}")
              stmtDeclNames := stmtDeclNames.push nm
            | ConstantInfo.defnInfo _ =>
              stmtDeclNames := stmtDeclNames.push nm
            | ConstantInfo.opaqueInfo _ =>
              stmtDeclNames := stmtDeclNames.push nm
            | _ => pure ()

  -- Also check declarations in the current file (for single-file `lean` checks without imports)
  if prefixes.contains "__LOCAL__" then
    for (nm, ci) in env.constants.map₂.toList do
      if !(nm.toString.startsWith "SandboxAxiomAudit.") then
        localDecls := localDecls.insert nm
        if isUserDeclName nm && Lean.isNoncomputable env nm then
          localNoncomp := localNoncomp.insert nm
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

  -- Collect local `noncomputable` constants referenced in exported theorem statements
  -- (walking local definitions referenced by `ci.type`, never proof bodies).
  let mut noncompStmtConsts : List String := []
  let mut noncompStmtThmCount : Nat := 0
  let mut noncompStmtSamples : List (String × List String) := []
  if !localNoncomp.isEmpty then
    for nm in thmNames do
      if let some (ConstantInfo.thmInfo v) := env.find? nm then
        let usedNc := collectStatementNoncomputable env localDecls localNoncomp v.type
        if !usedNc.isEmpty then
          noncompStmtThmCount := noncompStmtThmCount + 1
          for c in usedNc do
            noncompStmtConsts := insertSortedStr c noncompStmtConsts
          if noncompStmtSamples.length < 40 then
            noncompStmtSamples := noncompStmtSamples ++ [(nm.toString, usedNc.take 10)]

  let mut axiomModules : List (String × String) := []
  let mut totalTheorems : Nat := 0
  let mut constructiveThmCount : Nat := 0
  let mut classicalThmCount : Nat := 0
  let mut stdNonClassicalThmCount : Nat := 0
  let mut nonStdThmCount : Nat := 0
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
    let mut hasClassical := false
    let mut hasStd := false
    for a in axs do
      let s := a.toString
      if axiomModules.length < 256 && !axiomModules.any (fun p => p.1 == s) then
        if let some idx := env.getModuleIdxFor? a then
          if let some mod := modNames[idx.toNat]? then
            axiomModules := (s, mod.toString) :: axiomModules
      if isStandardAxiom a then
        hasStd := true
        if a == `Classical.choice then
          hasClassical := true
        stdAxiomsSet := insertSortedStr s stdAxiomsSet
      else
        hasNonStd := true
        nonStdAxiomsSet := insertSortedStr s nonStdAxiomsSet
        if a == `sorryAx || s == "sorryAx" then
          sorryDetected := true
        if a == `Lean.ofReduceBool || s == "Lean.ofReduceBool" ||
           a == `Lean.ofReduceNat || s == "Lean.ofReduceNat" then
          ofReduceBoolDetected := true
        if a == `Lean.trustCompiler || s == "Lean.trustCompiler" then
          trustCompilerDetected := true
    if hasNonStd then
      nonStdThmCount := nonStdThmCount + 1
      if nonStdEntries.length < 100 then
        nonStdEntries := nonStdEntries ++ [(nm.toString, axStrs)]
    else
      if !hasStd then
        constructiveThmCount := constructiveThmCount + 1
      else if hasClassical then
        classicalThmCount := classicalThmCount + 1
      else
        stdNonClassicalThmCount := stdNonClassicalThmCount + 1
      if sampleEntries.length < maxSample then
        sampleEntries := sampleEntries ++ [(nm.toString, axStrs)]

  let profileStr := axiomProfileLabel totalTheorems stdAxiomsSet nonStdAxiomsSet
  let allEntries := nonStdEntries ++ sampleEntries
  let mapParts := allEntries.map fun (k, vs) => jsonStr k ++ ":" ++ jsonStrArray vs
  let mapJson := "{" ++ String.intercalate "," mapParts ++ "}"
  let hazardSampleParts := hazardSamples.map fun (d, c, ty) => jsonHazardSample d c ty
  let hazardSampleJson := "[" ++ String.intercalate "," hazardSampleParts ++ "]"
  let noncompSampleParts := noncompStmtSamples.map fun (t, cs) => jsonNoncompSample t cs
  let noncompSampleJson := "[" ++ String.intercalate "," noncompSampleParts ++ "]"
  let out :=
    "{"
    ++ "\"target_modules_count\":" ++ toString targetModIdxs.size ++ ","
    ++ "\"built_theorems\":" ++ toString thmNames.size ++ ","
    ++ "\"audited_names\":[" ++ String.intercalate "," theoremLocations.toList ++ "],"
    ++ "\"total_theorems_checked\":" ++ toString totalTheorems ++ ","
    ++ "\"standard_axioms_used\":" ++ jsonStrArray stdAxiomsSet ++ ","
    ++ "\"nonstandard_axioms_detected\":" ++ jsonStrArray nonStdAxiomsSet ++ ","
    ++ "\"axiom_profile\":" ++ jsonStr profileStr ++ ","
    ++ "\"constructive_theorem_count\":" ++ toString constructiveThmCount ++ ","
    ++ "\"classical_theorem_count\":" ++ toString classicalThmCount ++ ","
    ++ "\"standard_nonclassical_theorem_count\":" ++ toString stdNonClassicalThmCount ++ ","
    ++ "\"sorry_ax_detected\":" ++ (if sorryDetected then "true" else "false") ++ ","
    ++ "\"of_reduce_bool_detected\":" ++ (if ofReduceBoolDetected then "true" else "false") ++ ","
    ++ "\"trust_compiler_detected\":" ++ (if trustCompilerDetected then "true" else "false") ++ ","
    ++ "\"nonstandard_theorem_count\":" ++ toString nonStdThmCount ++ ","
    ++ "\"assumption_modules\":{" ++ String.intercalate "," (axiomModules.map (fun p => jsonStr p.1 ++ ":" ++ jsonStr p.2)) ++ "},"
    ++ "\"axioms_by_theorem\":" ++ mapJson ++ ","
    ++ "\"totalization_hazards_count\":" ++ toString totalHazards ++ ","
    ++ "\"totalization_hazards_by_construct\":" ++ jsonCountMap hazardCounts ++ ","
    ++ "\"totalization_hazards_sample\":" ++ hazardSampleJson ++ ","
    ++ "\"noncomputable_statement_constants_count\":" ++ toString noncompStmtConsts.length ++ ","
    ++ "\"noncomputable_statement_theorems_count\":" ++ toString noncompStmtThmCount ++ ","
    ++ "\"noncomputable_statement_constants\":" ++ jsonStrArray (noncompStmtConsts.take 40) ++ ","
    ++ "\"noncomputable_statement_samples\":" ++ noncompSampleJson
    ++ "}"
  IO.println ("SANDBOX_AXIOMS_JSON:" ++ out)

end SandboxAxiomAudit
