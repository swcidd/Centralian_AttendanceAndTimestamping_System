import { test } from '@playwright/test';

const VT = 'http://127.0.0.1:8787';
const OUT = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Centralian_AttendanceAndTimestamping_System/docs/f1-evidence';
const DATE = '2026-12-14';
const CASES = ['TC-25', 'TC-26', 'TC-28', 'TC-29'];

test('capture TC-25..TC-29 terminal cards', async ({ page }) => {
  await page.goto(`${VT}/?run=${Date.now()}#cases`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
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