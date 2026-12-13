import { test } from '@playwright/test';
import { mkdirSync } from 'fs';

const VT = 'http://127.0.0.1:8787';
const OUT = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Centralian_AttendanceAndTimestamping_System/docs/f1-evidence';
const DATE = '2026-12-14';
mkdirSync(OUT, { recursive: true });

const CASES = ['TC-16', 'TC-17', 'TC-18', 'TC-19', 'TC-20', 'TC-21', 'TC-22', 'TC-23', 'TC-24'];

test('capture terminal case cards + summary', async ({ page }) => {
  await page.goto(`${VT}/?run=${Date.now()}#cases`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);

  await page.screenshot({ path: `${OUT}/summary_${DATE}.png`, fullPage: false });

  for (const cid of CASES) {
    const card = page.locator(`#case-${cid}`);
    if (await card.count()) {
      await card.scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(250);
      await card.screenshot({ path: `${OUT}/${cid}_${DATE}.png` });
      console.log(`captured ${cid}`);
    } else {
      console.log(`MISSING ${cid}`);
    }
  }
});