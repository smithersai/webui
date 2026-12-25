/** Documents that cover the constructs agents write. Shared by the parity tests and the benchmark. */
export const documents: Record<string, string> = {
  plan: await Bun.file(new URL('../demo/plan-1.mdx', import.meta.url)).text(),
  revisedPlan: await Bun.file(new URL('../demo/plan-2.mdx', import.meta.url)).text(),
  example: await Bun.file(new URL('../../../examples/plan/plan.mdx', import.meta.url)).text(),
  lists: '# L\n\n- a\n- b\n\n  second paragraph\n\n  - nested `x < y`\n\n- c\n\n1. one\n2. two\n\nafter\n\n- [x] done\n- [ ] open\n',
  fences: '```ts\nconst a: Map<string, number> = {}\n\nconst b = 1\n```\n\ntext\n\n~~~\n# not a heading\n~~~\n\n````md\n```\ninner\n```\n````\n',
  inline: 'Use `a < b` and `{x}` with **bold**, *em*, ~~old~~ and [a link](https://example.com "t").\nSecond line.\n\n> quote\n> more\n\n---\n\nHard  \nbreak\n',
  links: 'See [the spec][s] and https://example.com/a?b=1&c=2.\n\n[s]: https://example.com/spec\n',
  addresses: 'Open http://127.0.0.1:54321 or *"http://localhost:3000/a"*, not `http://127.0.0.1`.\n\n- https://example.com\n',
  expressions: "import { Badge } from 'smithers-webui/ui'\n\n{/* a comment */}\n\nTotal {3} of {'four'} <Badge variant=\"info\">new</Badge>\n\n<div className=\"mt-4\" id=\"box\">\n  **inside**\n\n  - x\n</div>\n",
  exported: "export const rows = [1, 2, 3]\n\nexport function Sum() {\n  const total = rows.reduce((a, b) => a + b, 0)\n\n  return <strong>{total}</strong>\n}\n\n# Sum\n\nThe sum is <Sum />.\n\nPlain text.\n",
  braces: "import { Card } from 'smithers-webui/ui'\n\n<Card title=\"a > b\">\n  ```js\n  if (a) { return '</Card>' }\n  ```\n\n  It's `</Card>` in code.\n</Card>\n\nafter\n",
  align: '| a | b | c |\n| :- | -: | :-: |\n| 1 | 2 | 3 |\n| x | y |\n',
  setext: 'Title\n=====\n\nSub\n---\n\nText & more &amp; "quotes" © \\* literal\n',
}
