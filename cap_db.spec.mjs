import { test } from '@playwright/test';
import { readdirSync } from 'fs';
import path from 'path';

const SRC = '/tmp/opencode/lab1/dbhtml';
const OUT = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Centralian_AttendanceAndTimestamping_System/docs/f1-evidence';

test('screenshot db evidence renders', async ({ page }) => {
  for (const f of readdirSync(SRC).filter(x => x.endsWith('.html'))) {
    const name = f.replace('.html', '');                      // tc-18_db_2026-12-14
    const png = `${OUT}/${name.replace(/^tc-/, 'TC-')}.png`;  // TC-18_db_2026-12-14.png
    await page.goto(`file://${path.join(SRC, f)}`);
    await page.waitForTimeout(200);
    const tbl = page.locator('table');
    await tbl.screenshot({ path: png });
    console.log('shot', png);
  }
});