import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage();

// Sign up first
await page.goto('http://localhost:5174/signup');
await page.waitForTimeout(3000);

console.log('Filling signup form...');
await page.fill('input[name="firstName"]', 'Test');
await page.fill('input[name="lastName"]', 'Instructor');
await page.fill('input[name="schoolId"]', 'INST-001');
await page.fill('input[name="email"]', 'test@instructor.local');
await page.fill('input[name="password"]', 'password123');
await page.click('button:has-text("Signup")');
await page.waitForTimeout(5000);

console.log('URL after signup:', page.url());

// Now log in
await page.goto('http://localhost:5174/login');
await page.waitForTimeout(3000);

console.log('Filling login form...');
await page.fill('input[name="email"]', 'test@instructor.local');
await page.fill('input[name="password"]', 'password123');
await page.click('button:has-text("Login")');
await page.waitForTimeout(5000);

console.log('URL after login:', page.url());

// Print all visible text
const texts = await page.locator('*').allTextContents();
console.log('\n=== ALL TEXT ===');
for (const t of texts) {
  if (t.trim() && t.length < 200) console.log(t.trim());
}

// Print all buttons
const buttons = await page.locator('button').all();
console.log('\n=== BUTTONS ===');
for (const b of buttons) {
  const text = await b.textContent();
  if (text?.trim()) console.log(text?.trim());
}

await page.screenshot({ path: '/tmp/after-login2.png', fullPage: true });
console.log('\nScreenshot saved to /tmp/after-login2.png');

await browser.close();
