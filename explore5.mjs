import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage();

// Sign up first
await page.goto('http://localhost:5174/signup');
await page.waitForTimeout(3000);

// Print all visible text
const texts = await page.locator('*').allTextContents();
console.log('=== SIGNUP PAGE TEXT ===');
for (const t of texts) {
  if (t.trim() && t.length < 200) console.log(t.trim());
}

// Print all inputs
const inputs = await page.locator('input').all();
console.log('\n=== INPUTS ===');
for (const i of inputs) {
  const type = await i.getAttribute('type');
  const placeholder = await i.getAttribute('placeholder');
  const name = await i.getAttribute('name');
  console.log(`type=${type} placeholder=${placeholder} name=${name}`);
}

// Print all buttons
const buttons = await page.locator('button').all();
console.log('\n=== BUTTONS ===');
for (const b of buttons) {
  const text = await b.textContent();
  if (text?.trim()) console.log(text?.trim());
}

await page.screenshot({ path: '/tmp/signup2.png', fullPage: true });
console.log('\nScreenshot saved to /tmp/signup2.png');

await browser.close();
