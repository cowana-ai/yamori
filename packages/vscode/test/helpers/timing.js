'use strict';
// Wall-clock budgets: as written on your machine, three times that on a shared CI runner,
// where another job can take the CPU for a moment (a real slowdown still goes far over).
const slack = process.env.CI ? 3 : 1;
module.exports = { budget: ms => ms * slack };
