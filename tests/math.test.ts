import { describe, expect, it } from 'vitest';
import { evaluateInlineMath } from '../shared/math';

describe('evaluateInlineMath', () => {
  it('evaluates subtraction and addition expressions cleanly', () => {
    const sub = evaluateInlineMath('12400 - 320', 12400);
    expect(sub).toEqual({
      ok: true,
      value: 12080,
      isExpression: true,
      isRelative: false,
    });

    const add = evaluateInlineMath('5000 + 125.50', 5000);
    expect(add).toEqual({
      ok: true,
      value: 5125.5,
      isExpression: true,
      isRelative: false,
    });
  });

  it('evaluates +delta relative to the pre-filled base value', () => {
    const rel = evaluateInlineMath('+450', 5000);
    expect(rel).toEqual({
      ok: true,
      value: 5450,
      isExpression: true,
      isRelative: true,
    });

    const relChain = evaluateInlineMath('+450 - 25.25', 5000);
    expect(relChain).toEqual({
      ok: true,
      value: 5424.75,
      isExpression: true,
      isRelative: true,
    });

    const relNeg = evaluateInlineMath('=-320', 12400);
    expect(relNeg).toEqual({
      ok: true,
      value: 12080,
      isExpression: true,
      isRelative: true,
    });
  });

  it('keeps plain numbers and negative balances idempotent across repeated blurs', () => {
    const plain = evaluateInlineMath('12080', 12400);
    expect(plain).toEqual({
      ok: true,
      value: 12080,
      isExpression: false,
      isRelative: false,
    });

    const negative = evaluateInlineMath('-500', 5000);
    expect(negative).toEqual({
      ok: true,
      value: -500,
      isExpression: false,
      isRelative: false,
    });
  });

  it('supports parentheses, multiplication, division, and comma decimals', () => {
    const res = evaluateInlineMath('(1000 + 250,50) * 2 / 5', 0);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toBe(500.2);
    }
  });

  it('rejects invalid expressions, division by zero, and malformed tokens', () => {
    for (const bad of ['', '   ', 'abc', '12400 +', '100 / 0', '100 200', '(500 + 20', '12..4']) {
      const res = evaluateInlineMath(bad, 1000);
      expect(res.ok, `Expected "${bad}" to fail`).toBe(false);
    }
  });
});
