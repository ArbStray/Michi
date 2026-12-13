'use strict';
// Required for its effect by e2e/playwright.config.ts, before it reads the port.
const { e2ePortProblem } = require('./testGuards.cjs');

const problem = e2ePortProblem();
if (problem) throw new Error(problem);
