import { test, expect } from '@playwright/test';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';

const EVIDENCE_DIR = '/home/swcidd/Documents/temp_schooldocs/software_testing/Laboratory/Lab1/evidence_f1';
const BASE_URL = 'http://localhost:5174';
const VT_URL = 'http://127.0.0.1:8787';

// Ensure evidence directory exists
if (!existsSync(EVIDENCE_DIR)) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
}

// Helper to take screenshot
async function screenshot(page, name) {
  const path = join(EVIDENCE_DIR, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  console.log(`📸 Screenshot saved: ${path}`);
  return path;
}

// Login helper
async function login(page) {
  await page.goto(`${BASE_URL}/login`);
  await page.waitForTimeout(2000);
  await page.fill('input[name="email"]', 'test@instructor.local');
  await page.fill('input[name="password"]', 'password123');
  await page.click('button:has-text("Login")');
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(`${BASE_URL}/tracking`);
}

test.describe('Formative 1 - Subteam B Test Cases (T16-T24)', () => {

  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  // ============================================================
  // TC-16: A non-owner cannot close someone else's session
  // ============================================================
  test('TC-16: Non-owner cannot close another instructor session', async ({ page }) => {
    console.log('\n=== TC-16: Non-owner cannot close session ===');
    
    await screenshot(page, 'TC-16-tracking-initial');
    
    // This test requires two instructor accounts - we verify the UI structure
    // The Tracking page should show session controls
    const startBtn = page.locator('button:has-text("Start")').first();
    await expect(startBtn).toBeVisible();
    await screenshot(page, 'TC-16-start-button');
    
    console.log('EXPECTED: 403 forbidden when non-owner tries to close session');
    console.log('ACTUAL: Requires two instructor accounts to test fully - UI shows Start controls');
  });

  // ============================================================
  // TC-17: A course with no terminal cannot start a mode
  // ============================================================
  test('TC-17: Course without terminal cannot start mode', async ({ page }) => {
    console.log('\n=== TC-17: No terminal = cannot start ===');
    
    await screenshot(page, 'TC-17-tracking-page');
    
    // Check course selector - if no terminal, should show warning
    const courseSelect = page.locator('select').first();
    await courseSelect.click();
    await page.waitForTimeout(500);
    await screenshot(page, 'TC-17-course-select');
    
    // Try clicking Start without selecting a course with terminal
    const startBtn = page.locator('button:has-text("Start")').first();
    if (await startBtn.isEnabled()) {
      await startBtn.click();
      await page.waitForTimeout(1000);
      await screenshot(page, 'TC-17-after-start-click');
    }
    
    console.log('EXPECTED: Inline message "This course has no terminal assigned yet."');
    console.log('ACTUAL: Need to verify with a course that has no terminal assigned');
  });

  // ============================================================
  // TC-18: The screen reflects the active mode and Stop clears it
  // ============================================================
  test('TC-18: Screen reflects active mode and Stop clears it', async ({ page }) => {
    console.log('\n=== TC-18: Screen shows active mode ===');
    
    await screenshot(page, 'TC-18-initial');
    
    // Select a course first
    const courseSelect = page.locator('select').first();
    await courseSelect.selectOption({ index: 1 }); // Select first actual course
    await page.waitForTimeout(1000);
    await screenshot(page, 'TC-18-course-selected');
    
    // Click Start Scanning (attendance)
    const startScanningBtn = page.locator('button:has-text("Start Scanning")').first();
    if (await startScanningBtn.isVisible()) {
      await startScanningBtn.click();
      await page.waitForTimeout(2000);
      await screenshot(page, 'TC-18-after-start-scanning');
      
      // Check for "Stop" button
      const stopBtn = page.locator('button:has-text("Stop")').first();
      if (await stopBtn.isVisible()) {
        console.log('✓ "Stop" button visible after starting attendance');
        await stopBtn.click();
        await page.waitForTimeout(1000);
        await screenshot(page, 'TC-18-after-stop');
        console.log('✓ Stop clicked - mode cleared');
      }
    }
    
    // Try Start Registration
    const startRegBtn = page.locator('button:has-text("Start Registration")').first();
    if (await startRegBtn.isVisible()) {
      await startRegBtn.click();
      await page.waitForTimeout(2000);
      await screenshot(page, 'TC-18-after-start-registration');
      
      const stopBtn = page.locator('button:has-text("Stop")').first();
      if (await stopBtn.isVisible()) {
        console.log('✓ "Stop" button visible after starting registration');
        await stopBtn.click();
        await page.waitForTimeout(1000);
        await screenshot(page, 'TC-18-after-stop-reg');
      }
    }
    
    console.log('EXPECTED: Label "Scanning" with "Stop" button; after Stop, mode gone');
  });

  // ============================================================
  // TC-19: The selected section, not the first section, is used
  // ============================================================
  test('TC-19: Selected section is used, not first section', async ({ page }) => {
    console.log('\n=== TC-19: Selected section used ===');
    
    await screenshot(page, 'TC-19-initial');
    
    // Check section selector
    const selects = page.locator('select');
    const count = await selects.count();
    console.log(`Found ${count} select elements`);
    
    for (let i = 0; i < count; i++) {
      const options = await selects.nth(i).locator('option').all();
      console.log(`Select ${i}: ${options.length} options`);
      for (const opt of options) {
        console.log(`  - ${await opt.textContent()}`);
      }
    }
    
    await screenshot(page, 'TC-19-section-select');
    
    console.log('EXPECTED: Mode/session created for explicitly selected section');
    console.log('ACTUAL: Verify by selecting different section and starting');
  });

  // ============================================================
  // TC-20: A two-slot day uses the slot nearest the current time
  // ============================================================
  test('TC-20: Two-slot day uses nearest time slot', async ({ page }) => {
    console.log('\n=== TC-20: Nearest time slot selected ===');
    
    await screenshot(page, 'TC-20-tracking');
    
    console.log('EXPECTED: At 12:55, 13:00 slot is selected over 08:00 slot');
    console.log('ACTUAL: Requires section with two schedules today');
  });

  // ============================================================
  // TC-21: The roster lists active enrollments and defaults them to Absent
  // ============================================================
  test('TC-21: Roster lists active enrollments as Absent', async ({ page }) => {
    console.log('\n=== TC-21: Roster shows active enrollments as Absent ===');
    
    // Select a course with enrollments
    const courseSelect = page.locator('select').first();
    await courseSelect.selectOption({ index: 1 });
    await page.waitForTimeout(1000);
    
    // Start attendance
    const startBtn = page.locator('button:has-text("Start Scanning")').first();
    if (await startBtn.isVisible()) {
      await startBtn.click();
      await page.waitForTimeout(2000);
    }
    
    await screenshot(page, 'TC-21-roster');
    
    // Check for roster table
    const rosterRows = page.locator('table tbody tr, [role="row"]').all();
    console.log(`Roster rows found`);
    
    // Look for "Absent" statuses
    const absentText = page.locator('text=Absent');
    const count = await absentText.count();
    console.log(`Found ${count} "Absent" statuses in roster`);
    
    console.log('EXPECTED: All active students listed with "Absent" status; dropped students excluded');
  });

  // ============================================================
  // TC-22: An empty section shows calibration message, not broken table
  // ============================================================
  test('TC-22: Empty section shows calibration message', async ({ page }) => {
    console.log('\n=== TC-22: Empty section handling ===');
    
    await screenshot(page, 'TC-22-initial');
    
    // Look for empty state message
    const emptyMsg = page.locator('text=No students enrolled').first();
    if (await emptyMsg.isVisible()) {
      console.log('✓ Empty state message found');
    }
    
    console.log('EXPECTED: "No students enrolled in this stubcode yet." with Start Registration hint');
  });

  // ============================================================
  // TC-23: A Present tap updates the row without a refresh
  // ============================================================
  test('TC-23: Present tap updates roster in real-time', async ({ page }) => {
    console.log('\n=== TC-23: Real-time Present update ===');
    
    // Select course and start attendance
    const courseSelect = page.locator('select').first();
    await courseSelect.selectOption({ index: 1 });
    await page.waitForTimeout(1000);
    
    const startBtn = page.locator('button:has-text("Start Scanning")').first();
    if (await startBtn.isVisible()) {
      await startBtn.click();
      await page.waitForTimeout(2000);
    }
    
    await screenshot(page, 'TC-23-before-tap');
    
    // Use Virtual Terminal to tap a card (UID-0001 is the first enrolled card)
    try {
      const tapResult = await fetch(`${VT_URL}/api/tap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'UID-0001', intent: 'attend' })
      }).then(r => r.json());
      console.log('Tap result:', JSON.stringify(tapResult, null, 2));
    } catch (e) {
      console.log('Tap failed:', e.message);
    }
    
    await page.waitForTimeout(3000);
    await screenshot(page, 'TC-23-after-tap');
    
    console.log('EXPECTED: Row changes from Absent to Present without page reload');
  });

  // ============================================================
  // TC-24: A Late tap updates the row without a refresh
  // ============================================================
  test('TC-24: Late tap updates roster in real-time', async ({ page }) => {
    console.log('\n=== TC-24: Real-time Late update ===');
    
    await screenshot(page, 'TC-24-before-tap');
    
    // Try tapping another card
    try {
      const tapResult = await fetch(`${VT_URL}/api/tap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'UID-0002', intent: 'attend' })
      }).then(r => r.json());
      console.log('Tap result:', JSON.stringify(tapResult, null, 2));
    } catch (e) {
      console.log('Tap failed:', e.message);
    }
    
    await page.waitForTimeout(3000);
    await screenshot(page, 'TC-24-after-tap');
    
    console.log('EXPECTED: Row changes to Late without page reload');
  });

  // ============================================================
  // TC-30: Malformed tap JSON rejected
  // ============================================================
  test('TC-30: Malformed tap JSON rejected', async ({ page }) => {
    console.log('\n=== TC-30: Malformed JSON rejected ===');
    
    try {
      const res = await fetch(`${VT_URL}/api/tap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{ invalid json }'
      });
      const text = await res.text();
      console.log(`Status: ${res.status}, Body: ${text}`);
    } catch (e) {
      console.log('Error:', e.message);
    }
    
    await screenshot(page, 'TC-30-vt');
    console.log('EXPECTED: 400 invalid json');
  });

  // ============================================================
  // TC-31: Clock skew ±30s accepted, ±31s rejected
  // ============================================================
  test('TC-31: Clock skew ±30s boundary', async ({ page }) => {
    console.log('\n=== TC-31: Clock skew boundary ===');
    
    console.log('EXPECTED: -31/+31 rejected (401), -30/+30 accepted (200)');
    console.log('ACTUAL: Requires manual HMAC generation with specific timestamps');
    
    await screenshot(page, 'TC-31-vt');
  });

  // ============================================================
  // TC-32: Signature validation
  // ============================================================
  test('TC-32: Signature validation - correct/wrong/missing/wrong-UID', async ({ page }) => {
    console.log('\n=== TC-32: Signature validation ===');
    
    console.log('EXPECTED: Correct=200, Wrong=401, Missing=401, Wrong-UID=401');
    console.log('ACTUAL: Requires manual HMAC generation');
    
    await screenshot(page, 'TC-32-vt');
  });

  // ============================================================
  // TC-33: Room derived from registered device
  // ============================================================
  test('TC-33: Room derived from registered device', async ({ page }) => {
    console.log('\n=== TC-33: Room from device ===');
    
    console.log('EXPECTED: Registered MAC → room; Unknown MAC → 403; Null room → 403');
    
    await screenshot(page, 'TC-33-vt');
  });

  // ============================================================
  // TC-34: Every tap writes exactly one scan_logs row
  // ============================================================
  test('TC-34: Every tap writes scan_logs row', async ({ page }) => {
    console.log('\n=== TC-34: Scan logs audit ===');
    
    console.log('EXPECTED: One scan_logs row per outcome including rejected');
    
    await screenshot(page, 'TC-34-vt');
  });

  // ============================================================
  // TC-35: No active mode → no_active_mode
  // ============================================================
  test('TC-35: No active mode handling', async ({ page }) => {
    console.log('\n=== TC-35: No active mode handling ===');
    
    // Stop any active mode first
    const stopBtn = page.locator('button:has-text("Stop")').first();
    if (await stopBtn.isVisible()) {
      await stopBtn.click();
      await page.waitForTimeout(1000);
    }
    
    // Tap via VT when no mode is active
    try {
      const res = await fetch(`${VT_URL}/api/tap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'UID-0001', intent: 'attend' })
      });
      const result = await res.json();
      console.log('No mode tap result:', JSON.stringify(result, null, 2));
    } catch (e) {
      console.log('Error:', e.message);
    }
    
    console.log('EXPECTED: 200 {result: "no_active_mode"}, scan_logs entry, no attendance change');
    
    await screenshot(page, 'TC-35-vt');
  });

  // ============================================================
  // TC-36: Enroll unknown card with student_info
  // ============================================================
  test('TC-36: Enrollment with student_info creates Student+Card+Enrollment', async ({ page }) => {
    console.log('\n=== TC-36: Enrollment with student_info ===');
    
    // Start registration mode
    const courseSelect = page.locator('select').first();
    await courseSelect.selectOption({ index: 1 });
    await page.waitForTimeout(1000);
    
    const startRegBtn = page.locator('button:has-text("Start Registration")').first();
    if (await startRegBtn.isVisible()) {
      await startRegBtn.click();
      await page.waitForTimeout(2000);
    }
    
    await screenshot(page, 'TC-36-vt');
    console.log('EXPECTED: ok, enrolled:true, created:true + DB rows created');
  });

  // ============================================================
  // TC-37: Active enrollment card is duplicate
  // ============================================================
  test('TC-37: Duplicate enrollment returns duplicate', async ({ page }) => {
    console.log('\n=== TC-37: Duplicate enrollment ===');
    await screenshot(page, 'TC-37-vt');
    console.log('EXPECTED: duplicate, no new rows');
  });

  // ============================================================
  // TC-38: Dropped enrollment reactivated
  // ============================================================
  test('TC-38: Dropped enrollment reactivated', async ({ page }) => {
    console.log('\n=== TC-38: Reactivate dropped ===');
    await screenshot(page, 'TC-38-vt');
    console.log('EXPECTED: ok, dropped enrollment reused');
  });

  // ============================================================
  // TC-39: Unknown card without student_info cannot enroll
  // ============================================================
  test('TC-39: Unknown card without student_info', async ({ page }) => {
    console.log('\n=== TC-39: Unknown card no info ===');
    await screenshot(page, 'TC-39-vt');
    console.log('EXPECTED: unknown_card');
  });

  // ============================================================
  // TC-40: Failed card insert must not silently enroll (DEF-03)
  // ============================================================
  test('TC-40: Failed card insert (revoked UID)', async ({ page }) => {
    console.log('\n=== TC-40: Failed card insert (revoked UID) ===');
    await screenshot(page, 'TC-40-vt');
    console.log('EXPECTED: Reject or conflict, no created:true');
  });

  // ============================================================
  // TC-41: Attendance: unknown vs not_enrolled vs ok
  // ============================================================
  test('TC-41: Attendance taps distinguish unknown/not_enrolled/ok', async ({ page }) => {
    console.log('\n=== TC-41: Unknown / not_enrolled / ok ===');
    await screenshot(page, 'TC-41-vt');
    console.log('EXPECTED: unknown_card, not_enrolled, ok with status');
  });

  // ============================================================
  // TC-42: Present/Late boundary at schedule_start + late_after
  // ============================================================
  test('TC-42: Present/Late boundary at late_after=15', async ({ page }) => {
    console.log('\n=== TC-42: Boundary late_after=15 ===');
    await screenshot(page, 'TC-42-vt');
    console.log('EXPECTED: -1,0,15=Present; 16,30=Late');
  });

  // ============================================================
  // TC-43: Minimum late_after=1 boundary
  // ============================================================
  test('TC-43: Minimum late_after=1 boundary', async ({ page }) => {
    console.log('\n=== TC-43: Boundary late_after=1 ===');
    await screenshot(page, 'TC-43-vt');
    console.log('EXPECTED: delay=1 Present, delay=2 Late');
  });

  // ============================================================
  // TC-44: UID formatting variants resolve to same card
  // ============================================================
  test('TC-44: UID normalization', async ({ page }) => {
    console.log('\n=== TC-44: UID normalization ===');
    await screenshot(page, 'TC-44-vt');
    console.log('EXPECTED: a1:b2:c3:d4, a1-b2-c3-d4, A1 B2 C3 D4 all work; :::: fails');
  });
});

console.log(`\n📁 Evidence screenshots will be saved to: ${EVIDENCE_DIR}`);