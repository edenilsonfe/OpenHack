import { z } from "zod";

// No arbitrary source, memory, addresses, calls, loops or unbounded ASTs. Tokens
// describe the signed 32-bit projection of a single native return value.
const token = z.union([
  z.number().int().min(-2147483648).max(2147483647),
  z.enum(["p0", "p1", "p2", "p3", "add", "sub", "mul"]),
]);
export type I32Expression = z.infer<typeof token>[];

export const expressionSchema = z.array(token).min(1).max(31).refine(tokens => {
  let depth = 0, used = 0;
  for (const t of tokens) {
    if (typeof t === "number") depth++;
    else if (t[0] === "p") {
      used |= 1 << Number(t[1]);
      depth++;
    } else if (--depth < 1) return false;
  }
  return depth === 1 && (used & (used + 1)) === 0;
}, "Invalid integer return expression.");

export function scalarFunction(tokens: I32Expression) {
  const valid = expressionSchema.parse(tokens);
  let arity = 0;
  const expressions: string[] = [];
  for (const t of valid) {
    if (typeof t === "number") expressions.push(String(t));
    else if (t === "add" || t === "sub" || t === "mul") {
      const right = expressions.pop()!, left = expressions.pop()!;
      expressions.push("(" + left + (t === "add" ? " + " : t === "sub" ? " - " : " * ") + right + ")");
    } else {
      arity = Math.max(arity, Number(t[1]) + 1);
      expressions.push(t);
    }
  }
  const parameters = Array.from({ length: arity }, (_, i) => "p" + i);
  return {
    parameters, expression: expressions[0]!,
    evaluate(args: number[]) {
      if (args.length !== arity || args.some(n => !Number.isInteger(n) || n < -2147483648 || n > 2147483647)) {
        throw new Error("Enter a signed 32-bit integer for each parameter.");
      }
      const stack: number[] = [];
      for (const t of valid) {
        if (typeof t === "number") stack.push(t);
        else if (t === "add" || t === "sub" || t === "mul") {
          const right = stack.pop()!, left = stack.pop()!;
          stack.push(t === "mul" ? Math.imul(left, right) : (t === "add" ? left + right : left - right) | 0);
        } else stack.push(args[Number(t[1])]!);
      }
      return stack[0]!;
    },
  };
}
