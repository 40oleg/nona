import Nona.Numeric

/-!
Arithmetic obligations for the constant-bound extension in ir/typed-loops.ts.
These are mathematical statements, not a proof of CFG recognition, heap
stability, binary64 comparison, or either instruction encoder. See the
theorem/guard/regression map in docs/numeric-loop-proof-720.md.
-/
namespace Nona.TypedLoops

/-- The integral nonnegative index is in range when the loop test and entry
guard hold. A common positive denominator also covers fractional bounds. -/
theorem tested_index (index numerator denominator length : Nat)
    (test : index * denominator < numerator)
    (guard : numerator ≤ length * denominator) : index < length := by
  apply Classical.byContradiction
  intro outside
  have order : length ≤ index := by omega
  have scaled := Nat.mul_le_mul_right denominator order
  omega

/-- The final update is included in the existing signed counter proof;
the BCE proof by itself does not establish this bound. -/
theorem unit_step_int32 (index bound : Int) (nonnegative : 0 ≤ index)
    (test : index < bound) (limit : bound ≤ 2147483647) :
    Numeric.InInt32 (index + 1) := by
  unfold Numeric.InInt32
  omega

/-- The complete element, not just its first byte, fits the buffer. The
producer must establish the view span; a signed counter is insufficient. -/
theorem byte_span (offset index width length bytes : Nat)
    (test : index < length) (view : offset + length * width ≤ bytes) :
    offset + index * width + width ≤ bytes := by
  have step : index + 1 ≤ length := by omega
  have scaled := Nat.mul_le_mul_right width step
  simp only [Nat.add_mul, Nat.one_mul] at scaled
  omega

/-- Length 2^32 requires a wider representation than its last byte index. -/
theorem length_not_last_address :
    (4294967296 : Nat) % 4294967296 = 0 ∧
    (4294967296 : Nat) - 1 < 4294967296 ∧
    (4294967296 : Nat) - 1 ≠ 4294967296 := by decide

/-- BCE accepts -0 as index zero; register induction separately excludes it. -/
theorem negative_zero_index : Numeric.integerValue .negativeZero = some 0 := rfl

end Nona.TypedLoops
