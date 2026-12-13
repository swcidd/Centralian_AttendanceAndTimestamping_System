import { test } from '@playwright/test';
import { mkdirSync } from 'fs';

const PORTAL = 'http://localhost:5173';
const OUT = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Centralian_AttendanceAndTimestamping_System/docs/f1-evidence';
const DATE = '2026-12-14';
mkdirSync(OUT, { recursive: true });

test('capture TC-27 roster', async ({ page }) => {
  await page.goto(`${PORTAL}/login`);
  await page.waitForTimeout(1500);
  await page.fill('input[name="email"]', 'test@instructor.local');
  await page.fill('input[name="password"]', 'password123');
  await page.click('button:has-text("Login")');
  await page.waitForTimeout(3500);

  await page.goto(`${PORTAL}/tracking`);
  await page.waitForTimeout(2000);

  const selects = page.locator('select');
  const n = await selects.count();
  for (let i = 0; i < n; i++) {
    const opts = await selects.nth(i).locator('option').allTextContents();
    console.log(`SELECT ${i}: ${JSON.stringify(opts)}`);
  }

  await selects.nth(0).selectOption({ label: 'F1 Rerun 3B' });
  await page.waitForTimeout(1500);
  const secOpts = await selects.nth(1).locator('option').evaluateAll(os => os.map(o => ({ v: o.value, t: o.textContent })));
  console.log('SECTION OPTIONS:', JSON.stringify(secOpts));

  const target = secOpts.find(o => o.t.includes('99801'));
  if (target) {
    await selects.nth(1).selectOption({ value: target.v });
    console.log('selected section', target.t);
  } else {
    console.log('99801 not found; selecting first real section');
    await selects.nth(1).selectOption({ index: 1 });
  }
  await page.waitForTimeout(2500);

  await page.screenshot({ path: `${OUT}/TC-27_${DATE}.png`, fullPage: false });
  console.log('captured TC-27 roster');
});