import Lean
import Std.Time

open Lean Elab Tactic

elab "linux_rfl" : tactic => do
  if System.Platform.isLinux then
    evalTactic (← `(tactic| rfl))
  else
    throwError "linux_rfl requires Linux"

theorem linux_example : 2 + 2 = 4 := by linux_rfl

elab "tuesday_rfl" : tactic => do
  let today ← Std.Time.PlainDate.now
  if today.weekday = .tuesday then
    evalTactic (← `(tactic| rfl))
  else
    throwError "tuesday_rfl only works on Tuesdays"

theorem tuesday_example : 2 + 2 = 4 := by tuesday_rfl

