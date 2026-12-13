import { test } from '@playwright/test';
import { mkdirSync } from 'fs';

const OUT = '/tmp/opencode/preview';
mkdirSync(OUT, { recursive: true });

const VT = 'http://127.0.0.1:8787';
const PORTAL = 'http://localhost:5174';

test('preview captures', async ({ page }) => {
  // 1) Virtual terminal - cases view
  await page.goto(`${VT}/?run=${Date.now()}#cases`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/terminal-cases.png`, fullPage: false });

  // 2) Virtual terminal - scan view (tap UI)
  await page.goto(`${VT}/?run=${Date.now()}#scan`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/terminal-scan.png`, fullPage: false });

  // 3) Portal login
  await page.goto(`${PORTAL}/login`);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/portal-login.png`, fullPage: false });

  // 4) Portal tracking (after login)
  await page.fill('input[name="email"]', 'test@instructor.local');
  await page.fill('input[name="password"]', 'password123');
  await page.click('button:has-text("Login")');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/portal-tracking.png`, fullPage: false });
});