// Many small pairs of features, each two branches of a small project: how the two meet, and whether that is
// bad. Not one story: other languages, other files, other reasons. 'none' is no meeting; '!git' is a pair
// git cannot merge.
import type { Edit } from './pairs.ts';

export const PAIRS: { name: string; want: string; files: Record<string, string>; a: Edit; b: Edit; parts?: Record<string, string>; saved?: boolean }[] = [
  {
    name: "use, not known (js)",
    want: 'use unknown',
    files: { 'price.js': `export function price(p, n) {
  return p.cost * n;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'price.js': `export function price(p, n) {
  if (n > 10) return p.cost * n * 0.9;
  return p.cost * n;
}
` },
    b: { 'cart.js': `import { price } from './price.js';
export const x = 1;
export function line(p) {
  return { name: p.name, sum: price(p, 2) };
}
` },
  },
  {
    name: "use, not known (py)",
    want: 'use unknown',
    files: { 'price.py': `def price(p, n):
    return p["cost"] * n
`, 'cart.py': `X = 1
` },
    a: { 'price.py': `def price(p, n):
    if n > 10:
        return p["cost"] * n * 0.9
    return p["cost"] * n
` },
    b: { 'cart.py': `from price import price
X = 1

def line(p):
    return {"name": p["name"], "sum": price(p, 2)}
` },
  },
  {
    name: "renamed (js)",
    want: 'use bad renamed',
    files: { 'price.js': `export function price(p, n) {
  return p.cost * n;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'price.js': `export function priceOf(p, n) {
  return p.cost * n;
}
` },
    b: { 'cart.js': `import { price } from './price.js';
export const x = 1;
export function line(p) {
  return price(p, 2);
}
` },
  },
  {
    name: "removed (py)",
    want: 'use bad gone',
    files: { 'price.py': `def price(p, n):
    return p["cost"] * n

def keep():
    return 1
`, 'cart.py': `X = 1
` },
    a: { 'price.py': `def keep():
    return 1
` },
    b: { 'cart.py': `import price
X = 1

def line(p):
    return price.price(p, 2)
` },
  },
  {
    name: "needs more (py)",
    want: 'use bad needs',
    files: { 'mail.py': `def send(to, text):
    return (to, text)
`, 'signup.py': `X = 1
` },
    a: { 'mail.py': `def send(to, text, lang):
    return (to, text + lang)
` },
    b: { 'signup.py': `from mail import send
X = 1

def welcome(user):
    send(user.mail, "Hi")
` },
  },
  {
    name: "needs more (ts)",
    want: 'use bad needs',
    files: { 'mail.ts': `export function send(to: string, text: string) {
  return post(to, text);
}
`, 'signup.ts': `export const x = 1;
` },
    a: { 'mail.ts': `export function send(to: string, text: string, lang: Lang) {
  return post(to, text + lang.code);
}
` },
    b: { 'signup.ts': `import { send } from './mail';
export const x = 1;
export function welcome(user) {
  send(user.mail, 'Hi');
}
` },
  },
  {
    name: "needs an option (js)",
    want: 'use bad needs',
    files: { 'mail.js': `export function send({ to, text }) {
  return to.trim() + text;
}
`, 'signup.js': `export const x = 1;
` },
    a: { 'mail.js': `export function send({ to, text, team }) {
  return to.trim() + text + team.name;
}
` },
    b: { 'signup.js': `import { send } from './mail.js';
export const x = 1;
export function welcome(user) {
  send({ to: user.mail, text: 'Hi' });
}
` },
  },
  {
    name: "optional extra (py)",
    want: 'use unknown',
    files: { 'mail.py': `def send(to, text):
    return (to, text)
`, 'signup.py': `X = 1
` },
    a: { 'mail.py': `def send(to, text, lang="en"):
    return (to, text + lang)
` },
    b: { 'signup.py': `from mail import send
X = 1

def welcome(user):
    send(user.mail, "Hi")
` },
  },
  {
    name: "cents (js)",
    want: 'use bad times',
    files: { 'price.js': `export function total(items) {
  return items.reduce((sum, one) => sum + one.cost, 0);
}
`, 'bill.js': `export const x = 1;
` },
    a: { 'price.js': `export function total(items) {
  return items.reduce((sum, one) => sum + one.cost, 0) * 100;
}
` },
    b: { 'bill.js': `import { total } from './price.js';
export const x = 1;
export function bill(items) {
  return 'You pay ' + total(items) + ' dollars';
}
` },
  },
  {
    name: "cents, turned back",
    want: 'use fine',
    files: { 'price.js': `export function total(items) {
  return items.reduce((sum, one) => sum + one.cost, 0);
}
`, 'bill.js': `export const x = 1;
` },
    a: { 'price.js': `export function total(items) {
  return items.reduce((sum, one) => sum + one.cost, 0) * 100;
}
` },
    b: { 'bill.js': `import { total } from './price.js';
export const x = 1;
export function bill(items) {
  return 'You pay ' + total(items) / 100 + ' dollars';
}
` },
  },
  {
    name: "a part gone (py)",
    want: 'use bad part',
    files: { 'user.py': `def load(id):
    return {"name": "x", "mail": "y"}
`, 'hello.py': `X = 1
` },
    a: { 'user.py': `def load(id):
    return {"full_name": "x", "mail": "y"}
` },
    b: { 'hello.py': `from user import load
X = 1

def hello(id):
    user = load(id)
    return "Hi " + user["name"]
` },
  },
  {
    name: "a part gone, destructured (ts)",
    want: 'use bad part',
    files: { 'user.ts': `export async function load(id) {
  return { name: 'x', mail: 'y' };
}
`, 'hello.ts': `export const x = 1;
` },
    a: { 'user.ts': `export async function load(id) {
  return { fullName: 'x', mail: 'y' };
}
` },
    b: { 'hello.ts': `import { load } from './user';
export const x = 1;
export async function hello(id) {
  const { name } = await load(id);
  return 'Hi ' + name;
}
` },
  },
  {
    name: "later (js)",
    want: 'use bad later',
    files: { 'user.js': `export function load(id) {
  return { name: 'x' };
}
`, 'hello.js': `export const x = 1;
` },
    a: { 'user.js': `export async function load(id) {
  return { name: await find(id) };
}
` },
    b: { 'hello.js': `import { load } from './user.js';
export const x = 1;
export function hello(id) {
  return 'Hi ' + load(id).name;
}
` },
  },
  {
    name: "nothing (js)",
    want: 'use bad nothing',
    files: { 'user.js': `export function load(id) {
  return { name: 'x' };
}
`, 'hello.js': `export const x = 1;
` },
    a: { 'user.js': `export function load(id) {
  if (!id) return null;
  return { name: 'x' };
}
` },
    b: { 'hello.js': `import { load } from './user.js';
export const x = 1;
export function hello(id) {
  return 'Hi ' + load(id).name;
}
` },
  },
  {
    name: "a word (py)",
    want: 'use bad word',
    files: { 'state.py': `def state(job):
    return "done" if job.end else "open"
`, 'list.py': `X = 1
` },
    a: { 'state.py': `def state(job):
    return "finished" if job.end else "open"
` },
    b: { 'list.py': `from state import state
X = 1

def old(jobs):
    return [j for j in jobs if state(j) == "done"]
` },
  },
  {
    name: "a rule (js)",
    want: 'use bad rule',
    files: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 5;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'ship.js': `export function shipping(sum) {
  if (sum >= 80) return 0;
  return 5;
}
` },
    b: { 'cart.js': `import { shipping } from './ship.js';
export const x = 1;
export function hint(sum) {
  if (sum < 50) return 'Add ' + (50 - sum) + ' more for free delivery';
  return 'Delivery ' + shipping(sum);
}
` },
  },
  {
    name: "a rule, both new",
    want: 'use fine',
    files: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 5;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'ship.js': `export function shipping(sum) {
  if (sum >= 80) return 0;
  return 5;
}
` },
    b: { 'cart.js': `import { shipping } from './ship.js';
export const x = 1;
export function hint(sum) {
  if (sum < 80) return 'Add ' + (80 - sum) + ' more for free delivery';
  return 'Delivery ' + shipping(sum);
}
` },
  },
  {
    name: "through a caller (py)",
    want: 'use bad times',
    files: { 'price.py': `def base(p):
    return p["cost"]
`, 'order.py': `from price import base

def total(o):
    return sum(base(p) for p in o)
`, 'bill.py': `X = 1
` },
    a: { 'price.py': `def base(p):
    return p["cost"] * 100
` },
    b: { 'bill.py': `from order import total
X = 1

def bill(o):
    return "You pay " + str(total(o))
` },
  },
  {
    name: "a value read (js)",
    want: 'use unknown',
    files: { 'order.js': `export class Order {
  close(items) {
    this.sum = items.length;
  }
}
`, 'bill.js': `export const x = 1;
` },
    a: { 'order.js': `export class Order {
  close(items) {
    this.sum = items.length + this.extra;
  }
}
` },
    b: { 'bill.js': `export const x = 1;
export function bill(order) {
  return 'Sum ' + order.sum;
}
` },
  },
  {
    name: "a kept key (js)",
    want: 'use bad part',
    files: { 'save.js': `export function save(draft) {
  localStorage.setItem('draft-v1', draft);
}
`, 'load.js': `export const x = 1;
` },
    a: { 'save.js': `export function save(draft) {
  localStorage.setItem('draft-v2', draft);
}
` },
    b: { 'load.js': `export const x = 1;
export function load() {
  return localStorage.getItem('draft-v1');
}
` },
  },
  {
    name: "same step, both the same",
    want: 'step fine !git',
    files: { 'a.py': `def fee(x):
    return x * 0.1

def other():
    return 1
` },
    a: { 'a.py': `def fee(x):
    return x * 0.2

def other():
    return 1
` },
    b: { 'a.py': `# now more
def fee(amount):
    return amount * 0.2

def other():
    return 1
` },
  },
  {
    name: "same step, git cannot",
    want: 'step unknown !git',
    files: { 'a.py': `def fee(x):
    return x * 0.1
` },
    a: { 'a.py': `def fee(x):
    return x * 0.2
` },
    b: { 'a.py': `def fee(x):
    return x * 0.3
` },
  },
  {
    name: "same step, git can",
    want: 'step unknown',
    files: { 'a.js': `export function fee(x) {
  let sum = x * 0.1;
  // a
  // b
  // c
  // d
  if (x > 5) sum += 1;
  return sum;
}
` },
    a: { 'a.js': `export function fee(x) {
  let sum = x * 0.2;
  // a
  // b
  // c
  // d
  if (x > 5) sum += 1;
  return sum;
}
` },
    b: { 'a.js': `export function fee(x) {
  let sum = x * 0.1;
  // a
  // b
  // c
  // d
  if (x > 9) sum += 1;
  return sum;
}
` },
  },
  {
    name: "apart",
    want: 'none',
    files: { 'a.js': `export function one() {
  return 1;
}
`, 'b.js': `export function two() {
  return 2;
}
` },
    a: { 'a.js': `export function one() {
  return 11;
}
` },
    b: { 'b.js': `export function two() {
  return 22;
}
` },
  },
  {
    name: "one only tidies",
    want: 'none',
    files: { 'price.js': `export function price(p, n) {
  return p.cost * n;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'price.js': `// What it costs.
export function price(item, count) {
  const cost = item.cost;
  return cost * count;
}
` },
    b: { 'cart.js': `import { price } from './price.js';
export const x = 1;
export function line(p) {
  return price(p, 2);
}
` },
  },
  {
    name: "tidy in the same file",
    want: 'none',
    files: { 'a.js': `export function one(x) {
  return x + 1;
}
export function two(x) {
  return x + 2;
}
` },
    a: { 'a.js': `export function one(value) {
  const sum = value + 1;
  return sum;
}
export function two(x) {
  return x + 2;
}
` },
    b: { 'a.js': `export function one(x) {
  return x + 1;
}
export function two(x) {
  return x + 3;
}
` },
  },
  {
    name: "order of what it takes (py)",
    want: 'use bad order',
    files: { 'm.py': `def move(src, to):
    return src, to
`, 'n.py': `X = 1
` },
    a: { 'm.py': `def move(to, src):
    return src, to
` },
    b: { 'n.py': `from m import move
X = 1

def go(a, b):
    move(a, b)
` },
  },
  {
    name: "twice (py)",
    want: 'use bad twice',
    files: { 'p.py': `def net(p):
    return p["cost"]
`, 'q.py': `X = 1
` },
    a: { 'p.py': `def net(p):
    return p["cost"] * 1.2
` },
    b: { 'q.py': `from p import net
X = 1

def gross(p):
    return net(p) * 1.2
` },
  },
  {
    name: "file moved (ts)",
    want: 'use bad gone',
    files: { 'lib/date.ts': `export function day(x: number) {
  return new Date(x).toDateString();
}
`, 'log.ts': `export const x = 1;
` },
    a: { 'lib/date.ts': null, 'lib/time.ts': `export function day(x: number) {
  return new Date(x).toDateString();
}
` },
    b: { 'log.ts': `import { day } from './lib/date';
export const x = 1;
export function log(at) {
  console.log(day(at));
}
` },
  },
  {
    name: "go arity",
    want: 'use bad needs',
    files: { 'go.mod': `module shop
`, 'price/price.go': `package price

func Total(n int) int {
	return n * 2
}
`, 'bill/bill.go': `package bill
` },
    a: { 'price/price.go': `package price

func Total(n int, rate int) int {
	return n * rate
}
` },
    b: { 'bill/bill.go': `package bill

import "shop/price"

func Bill(n int) int {
	return price.Total(n)
}
` },
  },
  {
    name: "unpack (py)",
    want: 'use bad pieces',
    files: { 'p.py': `def size(p):
    return p.w, p.h
`, 'q.py': `X = 1
` },
    a: { 'p.py': `def size(p):
    return p.w, p.h, p.d
` },
    b: { 'q.py': `from p import size
X = 1

def area(p):
    w, h = size(p)
    return w * h
` },
  },
  {
    name: "handles null",
    want: 'use fine',
    files: { 'user.js': `export function load(id) {
  return { name: 'x' };
}
`, 'hello.js': `export const x = 1;
` },
    a: { 'user.js': `export function load(id) {
  if (!id) return null;
  return { name: 'x' };
}
` },
    b: { 'hello.js': `import { load } from './user.js';
export const x = 1;
export function hello(id) {
  const user = load(id);
  if (!user) return 'Hi';
  return 'Hi ' + user.name;
}
` },
  },
  {
    name: "handles null (?.)",
    want: 'use fine',
    files: { 'user.js': `export function load(id) {
  return { name: 'x' };
}
`, 'hello.js': `export const x = 1;
` },
    a: { 'user.js': `export function load(id) {
  if (!id) return null;
  return { name: 'x' };
}
` },
    b: { 'hello.js': `import { load } from './user.js';
export const x = 1;
export function hello(id) {
  return 'Hi ' + (load(id)?.name ?? '');
}
` },
  },
  {
    name: "awaits it already",
    want: 'use fine',
    files: { 'user.js': `export function load(id) {
  return { name: 'x' };
}
`, 'hello.js': `export const x = 1;
` },
    a: { 'user.js': `export async function load(id) {
  return { name: await find(id) };
}
` },
    b: { 'hello.js': `import { load } from './user.js';
export const x = 1;
export async function hello(id) {
  return 'Hi ' + (await load(id)).name;
}
` },
  },
  {
    name: "a part added",
    want: 'use unknown',
    files: { 'user.py': `def load(id):
    return {"name": "x"}
`, 'hello.py': `X = 1
` },
    a: { 'user.py': `def load(id):
    return {"name": "x", "mail": "y"}
` },
    b: { 'hello.py': `from user import load
X = 1

def hello(id):
    return "Hi " + load(id)["name"]
` },
  },
  {
    name: "renamed but still given",
    want: 'use unknown',
    files: { 'p.js': `export function price(p) {
  return p.cost;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'p.js': `export function priceOf(p) {
  return p.cost + p.fee;
}
export { priceOf as price };
` },
    b: { 'c.js': `import { price } from './p.js';
export const x = 1;
export function line(p) {
  return price(p);
}
` },
  },
  {
    name: "calls the new way",
    want: 'use fine',
    files: { 'mail.py': `def send(to, text):
    return (to, text)
`, 'signup.py': `X = 1
` },
    a: { 'mail.py': `def send(to, text, lang):
    return (to, text + lang)
` },
    b: { 'signup.py': `from mail import send
X = 1

def welcome(user):
    send(user.mail, "Hi", "en")
` },
  },
  {
    name: "small number both have",
    want: 'use unknown',
    files: { 'r.js': `export function tries() {
  return go(3);
}
`, 'c.js': `export const x = 1;
` },
    a: { 'r.js': `export function tries() {
  return go(5);
}
` },
    b: { 'c.js': `import { tries } from './r.js';
export const x = 1;
export function pick(list) {
  tries();
  return list.slice(0, 3);
}
` },
  },
  {
    name: "result not used",
    want: 'use unknown',
    files: { 'log.js': `export function log(text) {
  return { at: 1, text };
}
`, 'c.js': `export const x = 1;
` },
    a: { 'log.js': `export function log(text) {
  console.log(text);
  return null;
}
` },
    b: { 'c.js': `import { log } from './log.js';
export const x = 1;
export function go() {
  log('hi');
  return 1;
}
` },
  },
  {
    name: "same name elsewhere",
    want: 'none',
    files: { 'a.js': `export function format(x) {
  return x + '!';
}
`, 'b.js': `export function format(x) {
  return x + '?';
}
`, 'c.js': `export const x = 1;
` },
    a: { 'a.js': `export function format(x) {
  return { x };
}
` },
    b: { 'c.js': `import { format } from './b.js';
export const x = 1;
export function go(x) {
  return format(x).trim();
}
` },
  },
  {
    name: "a local of that name",
    want: 'none',
    files: { 'a.js': `export function total(x) {
  return x + 1;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'a.js': `export function total(x) {
  return x + 2;
}
` },
    b: { 'c.js': `export const x = 1;
export function go(list) {
  let total = 0;
  for (const one of list) total += one;
  return total;
}
` },
  },
  {
    name: "only a log added",
    want: 'use unknown',
    files: { 'a.js': `export function total(x) {
  return x + 1;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'a.js': `export function total(x) {
  console.log('total', x);
  return x + 1;
}
` },
    b: { 'c.js': `import { total } from './a.js';
export const x = 1;
export function go(x) {
  return total(x) * 2;
}
` },
  },
  {
    name: "a helper taken out: tidy",
    want: 'none',
    files: { 'a.py': `def total(items):
    out = 0
    for i in items:
        out += i.cost * i.count
    return out
`, 'c.py': `X = 1
` },
    a: { 'a.py': `def line(i):
    return i.cost * i.count

def total(items):
    out = 0
    for i in items:
        out += line(i)
    return out
` },
    b: { 'c.py': `from a import total
X = 1

def bill(items):
    return total(items)
` },
  },
  {
    name: "types only: tidy",
    want: 'none',
    files: { 'a.ts': `export function total(x) {
  return x + 1;
}
`, 'c.ts': `export const x = 1;
` },
    a: { 'a.ts': `export function total(x: number): number {
  return x + 1;
}
` },
    b: { 'c.ts': `import { total } from './a';
export const x = 1;
export function go(x) {
  return total(x) * 2;
}
` },
  },
  {
    name: "type used by both",
    want: 'none',
    files: { 't.ts': `export interface User {
  name: string;
}
`, 'c.ts': `export const x = 1;
` },
    a: { 't.ts': `export interface User {
  name: string;
  mail?: string;
}
` },
    b: { 'c.ts': `import type { User } from './t';
export const x = 1;
export function hi(user: User) {
  return 'Hi ' + user.name;
}
` },
  },
  {
    name: "read me both",
    want: 'file unknown',
    files: { 'README.md': `# One

a

b

c

d
`, 'c.ts': `export const x = 1;
` },
    a: { 'README.md': `# Two

a

b

c

d
` },
    b: { 'README.md': `# One

a

b

c

e
` },
  },
  {
    name: "lock both",
    want: 'none',
    files: { 'package-lock.json': `{
 "a": 1,
 "b": 2,
 "c": 3,
 "d": 4,
 "e": 5
}
` },
    a: { 'package-lock.json': `{
 "a": 9,
 "b": 2,
 "c": 3,
 "d": 4,
 "e": 5
}
` },
    b: { 'package-lock.json': `{
 "a": 1,
 "b": 2,
 "c": 3,
 "d": 4,
 "e": 9
}
` },
  },
  {
    name: "same part, other files",
    want: 'part unknown',
    files: { 'a.js': `export function one() {
  return 1;
}
`, 'b.js': `export function two() {
  return 2;
}
` },
    a: { 'a.js': `export function one() {
  return 11;
}
` },
    b: { 'b.js': `export function two() {
  return 22;
}
` },
    parts: {"a.js":"both","b.js":"both"},
  },
  {
    name: "same file, two steps",
    want: 'file unknown',
    files: { 'a.js': `export function one() {
  return 1;
}
// a
// b
// c
export function two() {
  return 2;
}
` },
    a: { 'a.js': `export function one() {
  return 11;
}
// a
// b
// c
export function two() {
  return 2;
}
` },
    b: { 'a.js': `export function one() {
  return 1;
}
// a
// b
// c
export function two() {
  return 22;
}
` },
  },
  {
    name: "a small number, another thing",
    want: 'use unknown',
    files: { 'r.js': `export function tries(job) {
  if (job.tries > 3) return 'stop';
  return 'go';
}
`, 'c.js': `export const x = 1;
` },
    a: { 'r.js': `export function tries(job) {
  if (job.tries > 5) return 'stop';
  return 'go';
}
` },
    b: { 'c.js': `import { tries } from './r.js';
export const x = 1;
export function pick(job, people) {
  if (people.length > 3) return 'many';
  return tries(job);
}
` },
  },
  {
    name: "a small number, the same thing",
    want: 'use bad rule',
    files: { 'r.js': `export function tries(job) {
  if (job.tries > 3) return 'stop';
  return 'go';
}
`, 'c.js': `export const x = 1;
` },
    a: { 'r.js': `export function tries(job) {
  if (job.tries > 5) return 'stop';
  return 'go';
}
` },
    b: { 'c.js': `import { tries } from './r.js';
export const x = 1;
export function left(job) {
  if (tries(job) === 'stop') return 0;
  return 3 - job.tries;
}
` },
  },
  {
    name: "method renamed (py)",
    want: 'use bad renamed',
    files: { 's.py': `class Store:
    def find_user(self, id):
        return self.rows[id]
`, 'c.py': `from s import Store

X = 1
` },
    a: { 's.py': `class Store:
    def get_user(self, id):
        return self.rows[id]
` },
    b: { 'c.py': `from s import Store

X = 1

def hello(id):
    store = Store()
    return store.find_user(id)
` },
  },
  {
    name: "method takes more (ts)",
    want: 'use bad needs',
    files: { 's.ts': `export class Store {
  findUser(id: string) {
    return this.rows[id];
  }
}
`, 'c.ts': `export const x = 1;
` },
    a: { 's.ts': `export class Store {
  findUser(id: string, team: string) {
    return this.rows[team.trim() + id];
  }
}
` },
    b: { 'c.ts': `import { Store } from './s';
export const x = 1;
export function hello(store: Store, id: string) {
  return store.findUser(id);
}
` },
  },
  {
    name: "dict to object (py)",
    want: 'use bad kind',
    files: { 'u.py': `def names():
    return ["a", "b"]
`, 'c.py': `X = 1
` },
    a: { 'u.py': `def names():
    return {"a": 1, "b": 2}
` },
    b: { 'c.py': `from u import names
X = 1

def first():
    return names()[0]
` },
  },
  {
    name: "number to thing (js)",
    want: 'use bad kind',
    files: { 'u.js': `export function total(x) {
  return x * 2;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'u.js': `export function total(x) {
  return { sum: x * 2, tax: x };
}
` },
    b: { 'c.js': `import { total } from './u.js';
export const x = 1;
export function show(x) {
  return total(x).toFixed(2);
}
` },
  },
  {
    name: "constant to percent (py)",
    want: 'use bad times',
    files: { 'k.py': `RATE = 0.2
`, 'c.py': `X = 1
` },
    a: { 'k.py': `RATE = 20
` },
    b: { 'c.py': `from k import RATE
X = 1

def tax(x):
    return x * RATE
` },
  },
  {
    name: "discount turned over (js)",
    want: 'use bad meaning',
    files: { 'd.js': `export function off(price, rate) {
  return price * rate;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'd.js': `export function off(price, rate) {
  return price - price * rate;
}
` },
    b: { 'c.js': `import { off } from './d.js';
export const x = 1;
export function pay(p) {
  return p - off(p, 0.3);
}
` },
  },
  {
    name: "yes and no turned over (py)",
    want: 'use bad opposite',
    files: { 'd.py': `def is_open(shop):
    return shop.hour < 18
`, 'c.py': `X = 1
` },
    a: { 'd.py': `def is_open(shop):
    return not (shop.hour < 18)
` },
    b: { 'c.py': `from d import is_open
X = 1

def sign(shop):
    if is_open(shop):
        return "Come in"
    return "Closed"
` },
  },
  {
    name: "throws now (js)",
    want: 'use bad stops',
    files: { 'd.js': `export function find(list, id) {
  for (const one of list) if (one.id === id) return one.name;
  return null;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'd.js': `export function find(list, id) {
  for (const one of list) if (one.id === id) return one.name;
  throw new Error('none');
}
` },
    b: { 'c.js': `import { find } from './d.js';
export const x = 1;
export function title(list, id) {
  const name = find(list, id);
  if (!name) return 'Nobody';
  return name;
}
` },
  },
  {
    name: "dates another way (py)",
    want: 'use bad shape',
    files: { 'd.py': `def day(at):
    return at.strftime("%Y-%m-%d")
`, 'c.py': `X = 1
` },
    a: { 'd.py': `def day(at):
    return at.strftime("%d/%m/%Y")
` },
    b: { 'c.py': `from d import day
X = 1

def year(at):
    return day(at).split("-")[0]
` },
  },
  {
    name: "newest last (js)",
    want: 'use bad turned',
    files: { 'd.js': `export function posts(list) {
  return list.sort((a, b) => b.at - a.at);
}
`, 'c.js': `export const x = 1;
` },
    a: { 'd.js': `export function posts(list) {
  return list.sort((a, b) => a.at - b.at);
}
` },
    b: { 'c.js': `import { posts } from './d.js';
export const x = 1;
export function newest(list) {
  return posts(list)[0];
}
` },
  },
  {
    name: "field gone (js)",
    want: 'use bad part',
    files: { 'o.js': `export function close(order) {
  order.total = 5;
  return order;
}
`, 'c.js': `export const x = 1;
` },
    a: { 'o.js': `export function close(order) {
  order.amount = 5;
  return order;
}
` },
    b: { 'c.js': `export const x = 1;
export function bill(order) {
  return 'Sum ' + order.total;
}
` },
  },
  {
    name: "default export renamed file (tsx)",
    want: 'use bad gone',
    files: { 'ui/Card.tsx': `export default function Card({ title }) {
  return <div>{title}</div>;
}
`, 'page.tsx': `export const x = 1;
` },
    a: { 'ui/Card.tsx': null, 'ui/Tile.tsx': `export default function Tile({ title, tone }) {
  return <section className={tone}>{title}</section>;
}
` },
    b: { 'page.tsx': `import Card from './ui/Card';
export const x = 1;
export function Page() {
  return <Card title="Hi" />;
}
` },
  },
  {
    name: "component needs a prop (tsx)",
    want: 'use bad needs',
    files: { 'Card.tsx': `export function Card({ title }) {
  return <div>{title}</div>;
}
`, 'page.tsx': `export const x = 1;
` },
    a: { 'Card.tsx': `export function Card({ title, user }) {
  return <div>{title}{user.name}</div>;
}
` },
    b: { 'page.tsx': `import { Card } from './Card';
export const x = 1;
export function Page() {
  return <Card title="Hi" />;
}
` },
  },
  {
    name: "java arity",
    want: 'use bad needs',
    files: { 'shop/Price.java': `package shop;

public class Price {
  public static int total(int n) {
    return n * 2;
  }
}
`, 'shop/Bill.java': `package shop;

public class Bill {
}
` },
    a: { 'shop/Price.java': `package shop;

public class Price {
  public static int total(int n, int rate) {
    return n * rate;
  }
}
` },
    b: { 'shop/Bill.java': `package shop;

public class Bill {
  public static int bill(int n) {
    return Price.total(n);
  }
}
` },
  },
  {
    name: "saved, not committed",
    want: 'use bad renamed',
    files: { 'price.js': `export function price(p, n) {
  return p.cost * n;
}
`, 'cart.js': `export const x = 1;
` },
    a: { 'price.js': `export function priceOf(p, n) {
  return p.cost * n;
}
` },
    b: { 'cart.js': `import { price } from './price.js';
export const x = 1;
export function line(p) {
  return price(p, 2);
}
` },
    saved: true,
  },
  {
    name: "commonjs gone",
    want: 'use bad gone',
    files: { 'p.js': `function price(p) {
  return p.cost;
}
function keep() {
  return 1;
}
module.exports = { price, keep };
`, 'c.js': `const x = 1;
` },
    a: { 'p.js': `function keep() {
  return 1;
}
module.exports = { keep };
` },
    b: { 'c.js': `const shop = require('./p');
const x = 1;
function line(p) {
  return shop.price(p);
}
` },
  },
  {
    name: "keyword gone (py)",
    want: 'use bad extra',
    files: { 'm.py': `def send(to, text, urgent=False):
    return (to, text, urgent)
`, 'n.py': `X = 1
` },
    a: { 'm.py': `def send(to, text):
    return (to, text)
` },
    b: { 'n.py': `from m import send
X = 1

def go(a):
    send(a, "Hi", urgent=True)
` },
  },
  {
    name: "used it before, changed beside it",
    want: 'none',
    files: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 5;
}
`, 'cart.js': `import { shipping } from './ship.js';
export function cart(sum) {
  const cost = shipping(sum);
  return { sum, cost };
}
` },
    a: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 6;
}
` },
    b: { 'cart.js': `import { shipping } from './ship.js';
export function cart(sum) {
  const cost = shipping(sum);
  console.log('a cart');
  return { sum, cost };
}
` },
  },
  {
    name: "used it before, one more thing to choose",
    want: 'none',
    files: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 5;
}
`, 'answer.js': `import { shipping } from './ship.js';
export function answer(ask) {
  switch (ask.what) {
    case 'cost': {
      const cost = shipping(ask.sum);
      return { cost };
    }
  }
  return undefined;
}
` },
    a: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 6;
}
` },
    b: { 'answer.js': `import { shipping } from './ship.js';
export function answer(ask) {
  switch (ask.what) {
    case 'cost': {
      const cost = shipping(ask.sum);
      return { cost };
    }
    case 'hello':
      return { text: 'Hello' };
  }
  return undefined;
}
` },
  },
  {
    name: "used it before, uses the answer anew",
    want: 'use unknown',
    files: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 5;
}
`, 'cart.js': `import { shipping } from './ship.js';
export function cart(sum) {
  const cost = shipping(sum);
  return { sum, cost };
}
` },
    a: { 'ship.js': `export function shipping(sum) {
  if (sum >= 50) return 0;
  return 6;
}
` },
    b: { 'cart.js': `import { shipping } from './ship.js';
export function cart(sum) {
  const cost = shipping(sum);
  return { sum, cost, all: sum + cost };
}
` },
  },
  {
    name: "two things called the same",
    want: 'none',
    files: { 'run.js': `export function run(step) {
  step.name = 'a';
  return step;
}
`, 'plan.js': `export function plan(step) {
  step.name = 'b';
  return step;
}
`, 'show.js': `export const x = 1;
` },
    a: { 'run.js': `export function run(step) {
  step.name = 'a' + step.at;
  return step;
}
` },
    b: { 'show.js': `export const x = 1;
export function show(step) {
  return 'Step ' + step.name;
}
` },
  },
];
