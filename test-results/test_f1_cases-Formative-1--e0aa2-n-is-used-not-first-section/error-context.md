# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: test_f1_cases.spec.mjs >> Formative 1 - Subteam B Test Cases (T16-T24) >> TC-19: Selected section is used, not first section
- Location: test_f1_cases.spec.mjs:137:3

# Error details

```
Error: expect(page).toHaveURL(expected) failed

Expected: "http://localhost:5174/tracking"
Received: "http://localhost:5174/login"
Timeout:  5000ms

Call log:
  - Expect "toHaveURL" with timeout 5000ms
    14 × locator resolved to <html lang="en">…</html>
       - unexpected value "http://localhost:5174/login"

```

```yaml
- banner:
  - heading "Centralian Attendance & Timestamping System" [level=1]
- main:
  - img "Central Philippine University Logo"
  - paragraph: Failed to fetch
  - textbox "School Email" [required]: test@instructor.local
  - textbox "Password" [required]: password123
  - button "Login"
  - link "Signup":
    - /url: /signup
  - link "Encode a student card (local encoder)":
    - /url: /encode
```

# Test source

```ts
  1   | import { test, expect } from '@playwright/test';
  2   | import { writeFileSync, mkdirSync, existsSync } from 'fs';
  3   | import { join } from 'path';
  4   | 
  5   | const EVIDENCE_DIR = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Lab1/evidence_f1';
  6   | const BASE_URL = 'http://localhost:5174';
  7   | const VT_URL = 'http://127.0.0.1:8787';
  8   | 
  9   | // Ensure evidence directory exists
  10  | if (!existsSync(EVIDENCE_DIR)) {
  11  |   mkdirSync(EVIDENCE_DIR, { recursive: true });
  12  | }
  13  | 
  14  | // Helper to take screenshot
  15  | async function screenshot(page, name) {
  16  |   const path = join(EVIDENCE_DIR, `${name}.png`);
  17  |   await page.screenshot({ path, fullPage: true });
  18  |   console.log(`📸 Screenshot saved: ${path}`);
  19  |   return path;
  20  | }
  21  | 
  22  | // Login helper
  23  | async function login(page) {
  24  |   await page.goto(`${BASE_URL}/login`);
  25  |   await page.waitForTimeout(2000);
  26  |   await page.fill('input[name="email"]', 'test@instructor.local');
  27  |   await page.fill('input[name="password"]', 'password123');
  28  |   await page.click('button:has-text("Login")');
  29  |   await page.waitForTimeout(3000);
> 30  |   await expect(page).toHaveURL(`${BASE_URL}/tracking`);
      |                      ^ Error: expect(page).toHaveURL(expected) failed
  31  | }
  32  | 
  33  | test.describe('Formative 1 - Subteam B Test Cases (T16-T24)', () => {
  34  | 
  35  |   test.beforeEach(async ({ page }) => {
  36  |     await login(page);
  37  |   });
  38  | 
  39  |   // ============================================================
  40  |   // TC-16: A non-owner cannot close someone else's session
  41  |   // ============================================================
  42  |   test('TC-16: Non-owner cannot close another instructor session', async ({ page }) => {
  43  |     console.log('\n=== TC-16: Non-owner cannot close session ===');
  44  |     
  45  |     await screenshot(page, 'TC-16-tracking-initial');
  46  |     
  47  |     // This test requires two instructor accounts - we verify the UI structure
  48  |     // The Tracking page should show session controls
  49  |     const startBtn = page.locator('button:has-text("Start")').first();
  50  |     await expect(startBtn).toBeVisible();
  51  |     await screenshot(page, 'TC-16-start-button');
  52  |     
  53  |     console.log('EXPECTED: 403 forbidden when non-owner tries to close session');
  54  |     console.log('ACTUAL: Requires two instructor accounts to test fully - UI shows Start controls');
  55  |   });
  56  | 
  57  |   // ============================================================
  58  |   // TC-17: A course with no terminal cannot start a mode
  59  |   // ============================================================
  60  |   test('TC-17: Course without terminal cannot start mode', async ({ page }) => {
  61  |     console.log('\n=== TC-17: No terminal = cannot start ===');
  62  |     
  63  |     await screenshot(page, 'TC-17-tracking-page');
  64  |     
  65  |     // Check course selector - if no terminal, should show warning
  66  |     const courseSelect = page.locator('select').first();
  67  |     await courseSelect.click();
  68  |     await page.waitForTimeout(500);
  69  |     await screenshot(page, 'TC-17-course-select');
  70  |     
  71  |     // Try clicking Start without selecting a course with terminal
  72  |     const startBtn = page.locator('button:has-text("Start")').first();
  73  |     if (await startBtn.isEnabled()) {
  74  |       await startBtn.click();
  75  |       await page.waitForTimeout(1000);
  76  |       await screenshot(page, 'TC-17-after-start-click');
  77  |     }
  78  |     
  79  |     console.log('EXPECTED: Inline message "This course has no terminal assigned yet."');
  80  |     console.log('ACTUAL: Need to verify with a course that has no terminal assigned');
  81  |   });
  82  | 
  83  |   // ============================================================
  84  |   // TC-18: The screen reflects the active mode and Stop clears it
  85  |   // ============================================================
  86  |   test('TC-18: Screen reflects active mode and Stop clears it', async ({ page }) => {
  87  |     console.log('\n=== TC-18: Screen shows active mode ===');
  88  |     
  89  |     await screenshot(page, 'TC-18-initial');
  90  |     
  91  |     // Select a course first
  92  |     const courseSelect = page.locator('select').first();
  93  |     await courseSelect.selectOption({ index: 1 }); // Select first actual course
  94  |     await page.waitForTimeout(1000);
  95  |     await screenshot(page, 'TC-18-course-selected');
  96  |     
  97  |     // Click Start Scanning (attendance)
  98  |     const startScanningBtn = page.locator('button:has-text("Start Scanning")').first();
  99  |     if (await startScanningBtn.isVisible()) {
  100 |       await startScanningBtn.click();
  101 |       await page.waitForTimeout(2000);
  102 |       await screenshot(page, 'TC-18-after-start-scanning');
  103 |       
  104 |       // Check for "Stop" button
  105 |       const stopBtn = page.locator('button:has-text("Stop")').first();
  106 |       if (await stopBtn.isVisible()) {
  107 |         console.log('✓ "Stop" button visible after starting attendance');
  108 |         await stopBtn.click();
  109 |         await page.waitForTimeout(1000);
  110 |         await screenshot(page, 'TC-18-after-stop');
  111 |         console.log('✓ Stop clicked - mode cleared');
  112 |       }
  113 |     }
  114 |     
  115 |     // Try Start Registration
  116 |     const startRegBtn = page.locator('button:has-text("Start Registration")').first();
  117 |     if (await startRegBtn.isVisible()) {
  118 |       await startRegBtn.click();
  119 |       await page.waitForTimeout(2000);
  120 |       await screenshot(page, 'TC-18-after-start-registration');
  121 |       
  122 |       const stopBtn = page.locator('button:has-text("Stop")').first();
  123 |       if (await stopBtn.isVisible()) {
  124 |         console.log('✓ "Stop" button visible after starting registration');
  125 |         await stopBtn.click();
  126 |         await page.waitForTimeout(1000);
  127 |         await screenshot(page, 'TC-18-after-stop-reg');
  128 |       }
  129 |     }
  130 |     
```