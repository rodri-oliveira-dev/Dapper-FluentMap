import { createRequire } from 'node:module';

import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';

const require = createRequire(import.meta.url);
const { ci } = require('../lighthouserc.cjs');
const assertions = ci.assert.assertions;
const auditedCategories = Object.keys(assertions)
  .filter((assertion) => assertion.startsWith('categories:'))
  .map((assertion) => assertion.replace('categories:', ''));
const failures = [];
const configuredChromeFlags = ci.collect.settings.chromeFlags.split(/\s+/).filter(Boolean);

const chrome = await launch({
  chromeFlags: ['--headless=new', ...configuredChromeFlags],
  chromePath: process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH
});

try {
  for (const url of ci.collect.url) {
    const performanceScores = [];
    for (let run = 0; run < ci.collect.numberOfRuns; run += 1) {
      const result = await lighthouse(url, {
        logLevel: 'info',
        output: 'json',
        port: chrome.port,
        onlyCategories: auditedCategories
      });

      if (!result) {
        failures.push(`${url}: Lighthouse did not return a report`);
        continue;
      }

      for (const [assertion, [, options]] of Object.entries(assertions)) {
        const categoryId = assertion.replace('categories:', '');
        const score = result.lhr.categories[categoryId]?.score;

        console.log(`${url} run ${run + 1}: ${categoryId}=${score ?? 'missing'}`);
        if (categoryId === 'performance' && typeof score === 'number' && Number.isFinite(score)) {
          performanceScores.push(score);
          continue;
        }

        if (typeof score !== 'number' || !Number.isFinite(score) || score < options.minScore) {
          failures.push(
            `${url}: ${categoryId} score ${score ?? 'missing'} is below ${options.minScore}`
          );
        }
      }
    }

    // Performance is noisy on shared runners; require a complete sample and its median.
    // All other categories must pass on every run, and missing reports still fail.
    if (auditedCategories.includes('performance')) {
      if (performanceScores.length !== ci.collect.numberOfRuns) {
        failures.push(`${url}: incomplete performance sample (${performanceScores.length}/${ci.collect.numberOfRuns})`);
      } else {
        const sorted = [...performanceScores].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
        const minimum = assertions['categories:performance'][1].minScore;
        console.log(`${url}: median performance ${median} (${sorted.join(', ')})`);
        if (median < minimum) failures.push(`${url}: median performance score ${median} is below ${minimum}`);
      }
    }
  }
} finally {
  chrome.kill();
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
