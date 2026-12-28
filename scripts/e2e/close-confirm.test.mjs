// Close confirmation: a silent command, unsent text, the setting on every close path,
// and the pane menu staying inside a narrow window.

import { launch } from './lib.mjs'

export default async function closeConfirm() {
  const t = await launch('close-confirm', { visible: true })
  const { win } = t

  // A silent command in a Terminal is asked about.

  await t.step('silent command in a Terminal asks before closing', async () => {
    await t.startAgent('Terminal')
    // Run a command that prints once and then stays silent while it keeps running.
    // echo is a shell builtin, so the output triggers the working state.
    // sleep then runs as the foreground process, silent.
    await t.typeInto(0, 'echo start && sleep 1000')
    // Wait for the pane to go from working to quiet (the silence timer).
    await t.waitForState(0, 'quiet', 15000)
    t.check('the pane is quiet while the command still runs', (await t.stateOf(0)) === 'quiet')
    // Click the X on the pane.
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    // The in-app dialog must appear, not window.confirm.
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    const message = await win.locator('[data-testid=close-confirm-message]').textContent()
    t.check('the dialog says a command is still running', message.includes('still running'), message)
    await t.shot('01-silent-command-ask')
    // Cancel: the pane must stay.
    await win.click('[data-testid=close-confirm-cancel]')
    await win.waitForTimeout(300)
    t.check('cancelling keeps the pane', (await win.locator('[data-testid=pane]').count()) === 1)
  })

  await t.step('confirming the dialog closes the pane', async () => {
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    await win.click('[data-testid=close-confirm-ok]')
    await win.waitForTimeout(500)
    t.check('confirming closes the pane', (await win.locator('[data-testid=pane]').count()) === 0)
  })

  await t.step('a script asks too, and Enter on Cancel keeps the pane', async () => {
    await t.startAgent('Terminal')
    await t.typeInto(0, "sh -c 'echo start; sleep 1000; echo over'")
    await t.waitForState(0, 'quiet', 15000)
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    await win.focus('[data-testid=close-confirm-cancel]')
    await win.keyboard.press('Enter')
    await win.waitForTimeout(300)
    t.check('Enter on Cancel keeps the pane', (await win.locator('[data-testid=pane]').count()) === 1)
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    await win.keyboard.press('Enter')
    await win.waitForTimeout(500)
    t.check('Enter closes the pane', (await win.locator('[data-testid=pane]').count()) === 0)
  })

  await t.step('a program with a prompt of its own asks too, and no key reaches the pane behind the question', async () => {
    await t.startAgent('Terminal')
    await t.typeInto(0, "sh -c 'printf \"> \"; read answer; echo got $answer; sleep 1000'")
    await t.waitForState(0, 'idle', 15000)
    await t.pane(0).locator('.xterm').click()
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    t.check('a prompt that is not the shell asks', true)
    let behind = false
    for (let i = 0; i < 8; i++) {
      await win.keyboard.press('Tab')
      behind ||= await win.evaluate(() => Boolean(document.activeElement?.closest('[data-testid=pane]')))
    }
    t.check('Tab never leaves the question for the pane', !behind)
    await win.keyboard.press('Escape')
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { state: 'detached', timeout: 5000 })
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.click('[data-testid=close-confirm-ok]')
    await win.waitForSelector('[data-testid=pane]', { state: 'detached', timeout: 5000 })
  })

  // Typed but unsent text is asked about.

  await t.step('unsent text asks before closing', async () => {
    await t.startAgent('Terminal')
    // Type without pressing Enter.
    await t.pane(0).locator('.xterm').click()
    await win.keyboard.type('echo unsent')
    await win.waitForTimeout(500)
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    const message = await win.locator('[data-testid=close-confirm-message]').textContent()
    t.check('the dialog says text was not sent', message.includes('not been sent'), message)
    await t.shot('02-unsent-text-ask')
    await win.click('[data-testid=close-confirm-cancel]')
    await win.waitForTimeout(300)
    t.check('cancelling keeps the pane and the text', (await win.locator('[data-testid=pane]').count()) === 1)
    // Clean up: clear the line and close.
    await t.pane(0).locator('.xterm').click()
    await win.keyboard.press('Control+c')
    await win.waitForTimeout(300)
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForTimeout(500)
  })

  // The setting applies to the X.

  await t.step('the setting asks on X for an idle pane', async () => {
    // Turn on "Ask before closing a pane".
    await win.keyboard.press('Meta+,')
    await win.waitForSelector('[data-testid=settings-screen]', { timeout: 8000 })
    await win.click('[data-testid=settings-nav-general]')
    await win.waitForSelector('[data-testid=pref-confirm-close]', { timeout: 5000 })
    const toggle = win.locator('[data-testid=pref-confirm-close]')
    const checked = await toggle.getAttribute('aria-checked')
    if (checked !== 'true') await toggle.click()
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)

    // Open a Terminal at its prompt (idle).
    await t.startAgent('Terminal')
    await t.waitForState(0, 'idle', 8000)
    // Click X: the setting must ask, even though the pane is idle.
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForSelector('[data-testid=close-confirm-dialog]', { timeout: 5000 })
    t.check('the setting asks on X for an idle pane', true)
    await t.shot('03-setting-asks-on-x')
    await win.click('[data-testid=close-confirm-ok]')
    await win.waitForTimeout(500)
    t.check('confirming closes the idle pane', (await win.locator('[data-testid=pane]').count()) === 0)

    // Turn the setting back off.
    await win.keyboard.press('Meta+,')
    await win.waitForSelector('[data-testid=settings-screen]', { timeout: 8000 })
    await win.click('[data-testid=settings-nav-general]')
    await win.waitForSelector('[data-testid=pref-confirm-close]', { timeout: 5000 })
    const toggle2 = win.locator('[data-testid=pref-confirm-close]')
    const checked2 = await toggle2.getAttribute('aria-checked')
    if (checked2 === 'true') await toggle2.click()
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)
  })

  await t.step('without the setting an idle pane closes at once', async () => {
    await t.startAgent('Terminal')
    await t.waitForState(0, 'idle', 8000)
    await t.pane(0).locator('[aria-label="Close pane"]').click()
    await win.waitForTimeout(500)
    t.check('no dialog for an idle pane without the setting', (await win.locator('[data-testid=close-confirm-dialog]').count()) === 0)
    t.check('the pane closed', (await win.locator('[data-testid=pane]').count()) === 0)
  })

  // The pane menu stays inside a narrow window.

  await t.step('pane menu is not clipped in a narrow pane at the right edge', async () => {
    await win.setViewportSize({ width: 960, height: 700 })
    await win.waitForTimeout(500)
    // Open several panes so the layout makes narrow ones.
    await t.startAgent('Terminal')
    await t.startAgent('Terminal')
    await t.startAgent('Terminal')
    await t.startAgent('Terminal')
    await win.waitForTimeout(500)
    // Open the actions menu on the last (rightmost) pane.
    const paneCount = await win.locator('[data-testid=pane]').count()
    const lastPane = t.pane(paneCount - 1)
    await lastPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    const menu = win.locator('[data-testid=pane-actions-menu]')
    const menuVisible = await menu.count()
    t.check('the pane menu opens', menuVisible > 0)
    if (menuVisible > 0) {
      const menuBox = await menu.boundingBox()
      const viewport = win.viewportSize()
      t.check(
        'the menu stays inside the window',
        menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= viewport.width,
        `menu x=${menuBox?.x} w=${menuBox?.width} viewport=${viewport.width}`
      )
      await t.shot('04-menu-narrow-right')
    }
    await win.keyboard.press('Escape')
    await win.waitForTimeout(200)
  })

  await t.step('pane menu is not clipped in a narrow pane at the left edge', async () => {
    // Open the actions menu on the first (leftmost) pane.
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    const menu = win.locator('[data-testid=pane-actions-menu]')
    const menuVisible = await menu.count()
    if (menuVisible > 0) {
      const menuBox = await menu.boundingBox()
      const viewport = win.viewportSize()
      t.check(
        'the menu stays inside the window at the left edge',
        menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= viewport.width,
        `menu x=${menuBox?.x} w=${menuBox?.width} viewport=${viewport.width}`
      )
      await t.shot('05-menu-narrow-left')
    }
    await win.keyboard.press('Escape')
  })

  await t.step('pane menu at 1440px', async () => {
    await win.setViewportSize({ width: 1440, height: 900 })
    await win.waitForTimeout(500)
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    const menu = win.locator('[data-testid=pane-actions-menu]')
    if ((await menu.count()) > 0) {
      const menuBox = await menu.boundingBox()
      const viewport = win.viewportSize()
      t.check(
        'the menu stays inside the window at 1440px',
        menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= viewport.width,
        `menu x=${menuBox?.x} w=${menuBox?.width} viewport=${viewport.width}`
      )
      await t.shot('06-menu-1440')
    }
    // The panes move without a resize or a scroll: the menu goes along with its button.
    const actions = firstPane.locator('[aria-label="Pane actions"]')
    const rightEdges = async () => {
      const [a, b] = [await actions.boundingBox(), await menu.boundingBox()]
      return { button: a.x + a.width, menu: b.x + b.width, gap: b.y - a.y - a.height }
    }
    const besideButton = (e) => Math.abs(e.button - e.menu) < 2 && Math.abs(e.gap - 6) < 2
    const before = await rightEdges()
    await win.keyboard.press('Meta+Shift+f')
    await win.waitForTimeout(600)
    const beside = await rightEdges()
    t.check('the side panel moves the button', Math.abs(beside.button - before.button) > 20, JSON.stringify({ before, beside }))
    t.check('the menu follows its button when a side panel opens', besideButton(beside), JSON.stringify(beside))
    await win.keyboard.press('Meta+Enter')
    await win.waitForTimeout(600)
    const whole = await rightEdges()
    t.check('the menu follows its button when the pane is maximized', besideButton(whole), JSON.stringify(whole))
    await win.keyboard.press('Meta+Enter')
    await win.waitForTimeout(300)
    await win.keyboard.press('Meta+3')
    await menu.waitFor({ state: 'hidden', timeout: 5000 })
    t.check('an open menu goes away with its mode', true)
    await win.keyboard.press('Meta+2')
    await win.keyboard.press('Escape')
  })

  // --- Screenshots at 960 and 1440px, light and dark ---

  await t.step('screenshots at 960px dark', async () => {
    await win.setViewportSize({ width: 960, height: 700 })
    await win.waitForTimeout(500)
    // Open the pane menu for the screenshot.
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    await t.shot('07-960-dark-menu')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(200)
    await t.shot('08-960-dark')
  })

  await t.step('screenshots at 960px light', async () => {
    // Switch to a light theme through Settings > Appearance.
    await win.keyboard.press('Meta+,')
    await win.waitForSelector('[data-testid=settings-screen]', { timeout: 8000 })
    await win.click('[data-testid=settings-nav-appearance]')
    await win.waitForSelector('[data-testid=theme-daylight]', { timeout: 5000 })
    await win.click('[data-testid=theme-daylight]')
    await win.waitForTimeout(300)
    await win.keyboard.press('Escape')
    await win.waitForTimeout(500)
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    await t.shot('09-960-light-menu')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(200)
    await t.shot('10-960-light')
  })

  await t.step('screenshots at 1440px light', async () => {
    await win.setViewportSize({ width: 1440, height: 900 })
    await win.waitForTimeout(500)
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    await t.shot('11-1440-light-menu')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(200)
    await t.shot('12-1440-light')
  })

  await t.step('screenshots at 1440px dark', async () => {
    // Switch back to a dark theme.
    await win.keyboard.press('Meta+,')
    await win.waitForSelector('[data-testid=settings-screen]', { timeout: 8000 })
    await win.click('[data-testid=settings-nav-appearance]')
    await win.waitForSelector('[data-testid=theme-dusk]', { timeout: 5000 })
    await win.click('[data-testid=theme-dusk]')
    await win.waitForTimeout(300)
    await win.keyboard.press('Escape')
    await win.waitForTimeout(500)
    const firstPane = t.pane(0)
    await firstPane.locator('[aria-label="Pane actions"]').click()
    await win.waitForTimeout(300)
    await t.shot('13-1440-dark-menu')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(200)
    await t.shot('14-1440-dark')
  })

  return t.close()
}
