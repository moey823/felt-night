// Focused headless checks for account bet presets, mobile actions/chat, pause controls and announcements.
import {seedAvatar} from './avatar-fixture.mjs';

export default async function adjustments([one, two], sleep, roomPassword, {bettingDisplayOnly = false, wheelTargetsOnly = false} = {}) {
  const evaluate = (page, fn, ...args) =>
    page.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const layoutFailures = [];
  const visible = selector => {
    const node = document.querySelector(selector);
    if (!node) return false;
    const details = node.closest('details');
    if (details) details.open = true;
    return Boolean(node.offsetWidth);
  };

  async function wait(page, predicate, ...args) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const value = await evaluate(page, predicate, ...args);
      if (value) return value;
      await sleep(100);
    }
    throw Error('Timed out: ' + predicate + ' ' + args + ' | ' +
      await evaluate(page, () => document.body.innerText.slice(-1200)));
  }
  async function waitLong(page, predicate, ...args) {
    for (let attempt = 0; attempt < 350; attempt++) {
      const value = await evaluate(page, predicate, ...args);
      if (value) return value;
      await sleep(100);
    }
    throw Error('Timed out after 35 seconds: ' + predicate + ' ' + args + ' | ' +
      await evaluate(page, () => document.body.innerText.slice(-1200)));
  }
  async function click(page, selector) {
    await wait(page, query => {
      const node = document.querySelector(query);
      if (!node) return false;
      const details = node.tagName === 'SUMMARY' ? null : node.closest('details');
      const wasOpen = Boolean(details?.open);
      if (details) details.open = true;
      if (!node.offsetWidth || node.disabled || node.hidden) {
        if (details && !wasOpen) details.open = false;
        return false;
      }
      node.click();
      if (details && !wasOpen) details.open = false;
      return true;
    }, selector);
  }

  async function input(page, selector, value) {
    await evaluate(page, (query, next) => {
      const node = document.querySelector(query);
      if (!node) throw Error('Missing input ' + query);
      node.value = String(next);
      for (const type of ['input', 'change']) node.dispatchEvent(new Event(type, {bubbles: true}));
    }, selector, value);
  }
  const origin = await one.evaluate('location.origin');
  const api = origin + '/poker/api';
  async function request(path, session, data, method) {
    const headers = {Origin: origin};
    if (session) Object.assign(headers, {
      Cookie: session.cookie,
      'X-SitNgo-Session': session.session_proof,
      'X-SitNgo-CSRF': session.csrf,
    });
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(api + path, {
      method: method || (data === undefined ? 'GET' : 'POST'),
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    let body = {};
    try { body = await response.json(); } catch (_) {}
    if (!response.ok) throw Error(path + ' ' + response.status + ' ' + JSON.stringify(body));
    if (path === '/register' || path === '/login') {
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (!cookie) throw Error(path + ' did not issue a session cookie');
      return {...body, cookie};
    }
    return body.table || body;
  }
  async function signIn(page, user) {
    await wait(page, visible, '#login-name');
    await input(page, '#login-name', user.username);
    await input(page, '#login-password', user.password);
    await evaluate(page, () => document.querySelector('#login-form').requestSubmit());
    await wait(page, visible, '#app-panel');
  }
  async function switchUser(page, from, to) {
    if (from) {
      const logoutSelector = await evaluate(page, () =>
        document.querySelector('#table-view')?.hidden ? '#logout-button' : '#table-logout-button');
      await click(page, logoutSelector);
      await wait(page, visible, '#login-name');
    }
    await signIn(page, to);
  }
  async function openTable(page, name) {
    const alreadyOpen = await evaluate(page, () => Boolean(document.querySelector('#close-table-button')?.offsetWidth));
    if (alreadyOpen) {
      await click(page, '#close-table-button');
      await wait(page, visible, '#table-list');
    }
    await wait(page, tableName => {
      const button = [...document.querySelectorAll('[data-open-table]')]
        .find(node => node.innerText.includes(tableName));
      if (!button) return false;
      button.click();
      return true;
    }, name);
    await wait(page, tableName => document.querySelector('#view-table-name')?.textContent === tableName, name);
  }
  const stamp = Date.now().toString(36);
  async function register(label) {
    const username = ('Adj' + stamp + label).slice(0, 24);
    const password = 'FeltAdj_' + stamp + '_' + label + '_Pass';
    const account = {...await request('/register', null, {
      username, password, room_password: roomPassword,
    }), username, password};
    await seedAvatar(request, account);
    return account;
  }
  const host = await register('Host');
  const guest = await register('Guest');
  const third = await register('Third');
  const admin = await request('/login', null, {username:'admin', password:'test-admin-password'});
  const presetValues = {
    preflop_bb:[2,2.5,3,3.5,4],
    postflop_percent:[30,50,75,100,150],
  };
  await request('/admin/config', admin, {
    runout_seconds:1, showdown_seconds:0,
    blind_announcement_seconds:0, elimination_announcement_seconds:0,
    bet_presets:presetValues,
  });
  const hostShared = await request('/config', host);
  const guestShared = await request('/config', guest);
  assert(JSON.stringify(hostShared.config?.bet_presets) === JSON.stringify(presetValues) &&
    JSON.stringify(guestShared.config?.bet_presets) === JSON.stringify(presetValues),
  'Shared bet presets did not load identically for normal users: ' +
    JSON.stringify({host:hostShared.config?.bet_presets,guest:guestShared.config?.bet_presets}));
  console.log('Admin-managed bet presets are shared through GET /config for every normal account.');
  async function waitForConfig(path, key, expected) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const table = await request(path, host);
      if (table.config && Number(table.config[key]) === Number(expected)) return table;
      await sleep(100);
    }
    const table = await request(path, host);
    throw Error('Timed out waiting for saved table config ' + key + '=' + expected +
      ': ' + JSON.stringify(table.config));
  }
  await Promise.all([signIn(one, host), signIn(two, guest)]);

  const presetConfig = {
    name: 'Adjustments presets ' + stamp,
    starting_stack: 1000,
    small_blind: 5,
    big_blind: 10,
    level_minutes: 79,
    turn_seconds: 3600,
    buy_in: 10,
    payout_percentages: [60, 25, 15],
  };
  const created = await request('/tables', host, presetConfig);
  const presetPath = '/tables/' + created.id;
  await request(presetPath + '/seat', guest, {seat_no: 1});
  const extraPlayers = [];
  if (bettingDisplayOnly) {
    for (let seatNo = 2; seatNo < 9; seatNo++) {
      const username = ('Sizing' + stamp + seatNo).slice(0, 24);
      const password = 'Sizing_' + stamp + '_' + seatNo;
      const user = {...await request('/register', null, {username, password, room_password:roomPassword}), username, password};
      await seedAvatar(request, user);
      await request(presetPath + '/seat', user, {seat_no:seatNo});
      extraPlayers.push(user);
    }
  }
  const started = await request(presetPath + '/start', host, {});
  await Promise.all([openTable(one, presetConfig.name), openTable(two, presetConfig.name)]);
  const actorUser = [host, guest, ...extraPlayers].find(user => user.player.id === started.actor_id);
  assert(actorUser, 'Heads-up game began with an unexpected actor.');
  if (bettingDisplayOnly && extraPlayers.includes(actorUser)) {
    await switchUser(one, host, actorUser);
    await openTable(one, presetConfig.name);
  }
  const actorPage = actorUser === host || extraPlayers.includes(actorUser) ? one : two;
  const otherPage = actorPage === one ? two : one;
  await actorPage.resize(320, 568);
  await otherPage.resize(390, 844);
  await wait(actorPage, visible, '#action-panel:not([hidden]) #raise-amount:enabled');
  const foldAppearance = await evaluate(actorPage, () => {
    const node = document.querySelector('[data-action-slot="fold"]');
    const style = getComputedStyle(node);
    return {disabled:node.disabled, color:style.color, background:style.backgroundColor,
      opacity:Number(style.opacity), hasActiveStyle:node.classList.contains('fold-action')};
  });
  assert(!foldAppearance.disabled && foldAppearance.hasActiveStyle && foldAppearance.opacity >= 0.95 &&
    foldAppearance.background !== 'rgba(0, 0, 0, 0)' && foldAppearance.color !== 'rgb(177, 190, 178)',
    'A legal Fold action must look active, not like a disabled or quiet button: ' + JSON.stringify(foldAppearance));
  const fivePresets = await evaluate(actorPage, () => {
    const buttons = [...document.querySelectorAll('#action-panel [data-raise-preset]')];
    return {
      count: buttons.length,
      visible: buttons.filter(node => node.offsetWidth && !node.hidden).length,
      labels: buttons.map(node => node.textContent.trim()),
      targets: buttons.map(node => Number(node.dataset.target)),
      boxes: buttons.map(node => {
        const r = node.getBoundingClientRect();
        return [r.left, r.top, r.right, r.bottom];
      }),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      scrollY:window.scrollY,
      verticalOverflow:document.documentElement.scrollHeight > innerHeight + 1,
      viewport: [innerWidth, innerHeight],
    };
  });
  assert(fivePresets.count === 5 && fivePresets.visible === 5,
    'Five raise presets are not visible at 320px: ' + JSON.stringify(fivePresets));
  const expectedPresetTargets = [20, 25, 30, 35, 40];
  assert(JSON.stringify(fivePresets.targets) === JSON.stringify(expectedPresetTargets),
    'Five preflop preset targets do not reflect the shared admin settings: ' + JSON.stringify(fivePresets));
  assert(!fivePresets.overflow && fivePresets.boxes.every(([left, top, right, bottom]) =>
    left >= -1 && top >= -1 && right <= 321 && bottom <= 569),
  'Preset buttons are clipped or cause page overflow at 320px: ' + JSON.stringify(fivePresets));
  assert(fivePresets.scrollY <= 1 && !fivePresets.verticalOverflow,
    'Gameplay page scrolled or overflowed vertically at 320px: ' + JSON.stringify(fivePresets));
  await actorPage.screenshot('presets-320x568');

  // Sizing is a preview: selecting a preset or moving the slider must show
  // the exact street total without committing a poker action.
  async function assertRaisePreview(expected) {
    const preview = await evaluate(actorPage, () => {
      const node = document.querySelector('#raise-preview');
      const amount = document.querySelector('#raise-preview-amount');
      const button = document.querySelector('[data-action-slot="raise"]');
      const rect = node.getBoundingClientRect();
      const slider = document.querySelector('#raise-amount').getBoundingClientRect();
      const manualEntry = document.querySelector('#raise-amount-text');
      const manualRect = manualEntry.getBoundingClientRect();
      const entry = manualEntry.closest('.raise-amount-entry');
      const entryRect = entry.getBoundingClientRect();
      const unitRect = entry.querySelector('.raise-amount-unit').getBoundingClientRect();
      const dockRect = document.querySelector('#action-panel').getBoundingClientRect();
      const pot = document.querySelector('#pot-amount');
      return {
        text:amount.textContent, label:document.querySelector('#raise-preview-label').textContent,
        button:button.querySelector('.action-button-amount').textContent,
        font:parseFloat(getComputedStyle(amount).fontSize),
        potFont:parseFloat(getComputedStyle(pot).fontSize),
        visible:rect.width > 0 && rect.height >= 28 && getComputedStyle(node).visibility === 'visible',
        fits:amount.scrollWidth <= amount.clientWidth + 1 && rect.left >= 0 && rect.right <= innerWidth,
        separate:rect.right <= entryRect.left + 1 && entryRect.right <= slider.left + 1 && unitRect.right <= entryRect.right + 1,
        stacked:rect.bottom <= entryRect.top + 1 && entryRect.bottom <= slider.top + 1 && unitRect.right <= entryRect.right + 1,
        sideBySideAboveSlider:rect.right <= entryRect.left + 1 && Math.max(rect.bottom, entryRect.bottom) <= slider.top + 1 &&
          unitRect.right <= entryRect.right + 1,
        manualVisible:manualRect.width >= 70 && manualRect.height >= 24 && manualRect.left >= 0 && manualRect.right <= innerWidth,
        manualBounds:[manualRect.left,manualRect.top,manualRect.right,manualRect.bottom],
        entryBounds:[entryRect.left,entryRect.top,entryRect.right,entryRect.bottom],
        sliderBounds:[slider.left,slider.top,slider.right,slider.bottom],
        viewport:[innerWidth,innerHeight],
        shortLandscape:innerWidth >= 600 && innerHeight <= 500,
        wideSideDock:innerWidth >= 701 && innerHeight <= 500,
        sliderInsideDock:slider.left >= dockRect.left && slider.right <= dockRect.right,
        reactionShortcutsVisible:[...document.querySelectorAll('#reaction-shortcuts .reaction-shortcut')].every(node => node.getBoundingClientRect().width > 0),
        manualFont:parseFloat(getComputedStyle(manualEntry).fontSize),
        manualValue:manualEntry.value,
        unit:entry.querySelector('.raise-amount-unit').textContent.trim(),
        accessible:manualEntry.getAttribute('aria-label') === 'Raise to total in chips',
        value:Number(document.querySelector('#raise-amount').value)
      };
    });
    const fitsLayout = preview.wideSideDock ? preview.sideBySideAboveSlider
      : preview.shortLandscape ? preview.stacked : preview.separate;
    assert(preview.visible && preview.fits && fitsLayout &&
      preview.manualVisible && preview.manualFont >= 16 && preview.manualValue === String(expected) &&
      preview.unit === 'chips' && preview.accessible && preview.sliderInsideDock && preview.reactionShortcutsVisible &&
      preview.font >= (String(expected).length >= 4 ? 16 : 18) && preview.potFont >= 18 && preview.value === expected &&
      preview.text.replaceAll(',', '') === String(expected) && preview.button.replaceAll(',', '') === String(expected) &&
      preview.label === 'Raise to', 'Raise-to preview is missing, stale, clipped, or too small: ' + JSON.stringify(preview));
  }
  async function sliderGeometry() {
    return evaluate(actorPage, () => {
      const slider = document.querySelector('#raise-amount');
      const hitBox = slider.getBoundingClientRect();
      const rail = slider.nextElementSibling.getBoundingClientRect();
      const raise = document.querySelector('[data-action-slot="raise"]').getBoundingClientRect();
      const fraction = parseFloat(getComputedStyle(slider.parentElement).getPropertyValue('--raise-slider-position')) / 100;
      return {
        min:Number(slider.min), max:Number(slider.max), value:Number(slider.value), fraction,
        rangeText:slider.getAttribute('aria-valuetext'),
        thumbX:rail.left + fraction * rail.width,
        railStart:rail.left, railWidth:rail.width,
        left:hitBox.left, right:hitBox.right, top:hitBox.top, height:hitBox.height,
        raiseY:raise.top + raise.height / 2,
        actions:[...document.querySelectorAll('[data-action-slot]')].map(button => {
          const rect = button.getBoundingClientRect();
          return [rect.left,rect.top,rect.width,rect.height];
        }),
      };
    });
  }

  const beforeSizing = await request(presetPath, actorUser);
  await actorPage.bringToFront();
  await click(actorPage, '[data-raise-preset]');
  await assertRaisePreview(20);
  const phoneSlider = await sliderGeometry();
  assert(phoneSlider.value === phoneSlider.min && phoneSlider.fraction === 0 &&
    phoneSlider.railWidth >= 70 && phoneSlider.height >= 32,
    'The phone slider needs a reachable minimum and a broad touch target: ' + JSON.stringify(phoneSlider));

  // A trusted grab off-center within the thumb should keep the amount steady.
  const grabOffset = 8;
  const grabY = phoneSlider.top + 4;
  await actorPage.pressAt(phoneSlider.thumbX + grabOffset, grabY);
  await assertRaisePreview(phoneSlider.min);
  await actorPage.releaseAt(phoneSlider.thumbX + grabOffset, grabY);
  const thirdX = phoneSlider.railStart + phoneSlider.railWidth * .3;
  await actorPage.dragAt(phoneSlider.thumbX + grabOffset, grabY, thirdX + grabOffset, grabY);
  const smallRaise = await sliderGeometry();
  assert(smallRaise.value >= 35 && smallRaise.value <= 45 && Number.isInteger(smallRaise.value),
    'A short trusted drag should reach a common small whole-chip raise: ' + JSON.stringify(smallRaise));
  await assertRaisePreview(smallRaise.value);

  // Move outside the slider and release directly over Raise. The amount clamps
  // to all in, and the later turn check verifies nothing was submitted.
  await actorPage.dragAt(smallRaise.thumbX, grabY, smallRaise.right - 1, smallRaise.raiseY);
  await assertRaisePreview(smallRaise.max);
  const allIn = await sliderGeometry();
  assert(allIn.fraction === 1 && allIn.rangeText.includes(allIn.max.toLocaleString('en-US')),
    'The endpoint must be the exact all-in with current accessible text: ' + JSON.stringify(allIn));
  await actorPage.dragAt(allIn.thumbX, grabY, allIn.left + 1, allIn.raiseY);
  await assertRaisePreview(allIn.min);
  await actorPage.pressKey('End', 35);
  await assertRaisePreview(allIn.max);
  await actorPage.pressKey('Home', 36);
  await actorPage.pressKey('ArrowRight', 39);
  await assertRaisePreview(allIn.min + 1);

  await input(actorPage, '#raise-amount-text', 50);
  await assertRaisePreview(50);
  const typed = await sliderGeometry();
  assert(typed.fraction >= .24 && typed.fraction <= .5 &&
    JSON.stringify(typed.actions) === JSON.stringify(phoneSlider.actions),
    'A typed common bet must move the thumb noticeably without shifting the action buttons: ' + JSON.stringify(typed));
  await click(actorPage, '[data-raise-preset][data-target="30"]');
  const preset = await sliderGeometry();
  assert(preset.value === 30 && preset.fraction > 0 && preset.fraction < typed.fraction,
    'A preset must move the thumb back to the matching total: ' + JSON.stringify(preset));
  await assertRaisePreview(30);

  // Drag diagonally so native viewport panning would interrupt a touch without
  // pointer capture and touch-action support.
  const touchX = preset.railStart + preset.railWidth * .39;
  await actorPage.touchDragAt(preset.thumbX, preset.top + preset.height / 2, touchX, preset.top - 20);
  const touchDraft = await sliderGeometry();
  assert(touchDraft.value >= 48 && touchDraft.value <= 58,
    'The trusted touch drag must reach the intended small bet: ' + JSON.stringify(touchDraft));
  await assertRaisePreview(touchDraft.value);
  await input(actorPage, '#raise-amount', 50);
  await assertRaisePreview(50);
  await sleep(1100);
  await assertRaisePreview(50);
  await evaluate(actorPage, () => {
    const manual = document.querySelector('#raise-amount-text');
    manual.focus();
    manual.value = '';
    manual.dispatchEvent(new Event('input', {bubbles:true}));
  });
  await sleep(1100);
  const emptyAfterPolling = await evaluate(actorPage, () => ({
    value:document.querySelector('#raise-amount-text').value,
    focused:document.activeElement === document.querySelector('#raise-amount-text'),
    invalid:document.querySelector('#raise-amount-text').getAttribute('aria-invalid'),
    disabled:document.querySelector('[data-action-slot="raise"]').disabled,
  }));
  assert(emptyAfterPolling.value === '' && emptyAfterPolling.focused && emptyAfterPolling.invalid === 'true' && emptyAfterPolling.disabled,
    'Polling must preserve a focused intermediate empty draft without allowing stale submission: ' + JSON.stringify(emptyAfterPolling));
  await input(actorPage, '#raise-amount', 50);
  await assertRaisePreview(50);
  const afterSizing = await request(presetPath, actorUser);
  assert(beforeSizing.turn_version === afterSizing.turn_version && beforeSizing.actor_id === afterSizing.actor_id &&
    beforeSizing.pot === afterSizing.pot, 'Choosing a raise-to amount unexpectedly submitted an action.');
  await actorPage.screenshot('raise-preview-320x568');

  if (bettingDisplayOnly) {
    for (const [width,height] of [[1366,768],[390,844],[360,740],[320,568],[768,1024],[667,375],[844,390]]) {
      await actorPage.resize(width,height);
      await sleep(250);
      await assertRaisePreview(50);
      const sizing = await sliderGeometry();
      const minimumWidth = width === 667 ? 80 : height <= 500 ? 136 : width <= 360 ? 70 : 120;
      const minimumHeight = width >= 701 && height <= 500 ? 44 : 32;
      assert(sizing.railWidth >= minimumWidth && sizing.height >= minimumHeight &&
        sizing.fraction > 0 && sizing.fraction < .5,
        'The sizing track must remain usable at '+width+'x'+height+': '+JSON.stringify(sizing));
      const bounds = await evaluate(actorPage, () => {
        const pot=document.querySelector('#pot-display'), value=document.querySelector('#pot-amount');
        const r=pot.getBoundingClientRect();
        const overlap=node=>{const n=node.getBoundingClientRect();return r.left<n.right-1&&r.right>n.left+1&&r.top<n.bottom-1&&r.bottom>n.top+1;};
        return {visible:getComputedStyle(pot).visibility==='visible', fits:value.scrollWidth<=value.clientWidth+1,
          inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,
          collisions:[...document.querySelectorAll('#seat-grid .seat-card[data-player-id],#board-cards .playing-card')].filter(overlap).length,
          overflow:document.documentElement.scrollWidth>innerWidth+1||document.documentElement.scrollHeight>innerHeight+1};
      });
      assert(bounds.visible && bounds.fits && bounds.inside && !bounds.collisions && !bounds.overflow,
        'Larger pot does not fit at '+width+'x'+height+': '+JSON.stringify(bounds));
      await actorPage.screenshot('betting-display-'+width+'x'+height);
    }
    await input(actorPage, '#raise-amount', 1000);
    await assertRaisePreview(1000);
    await click(actorPage, '[data-chip-display-toggle]');
    const bb = await evaluate(actorPage, () => ({label:document.querySelector('#raise-preview-label').textContent,
      amount:document.querySelector('#raise-preview-amount').textContent, value:document.querySelector('#raise-amount').value,
      manualUnit:document.querySelector('.raise-amount-unit').textContent.trim(),
      manualLabel:document.querySelector('#raise-amount-text').getAttribute('aria-label')}));
    assert(bb.label==='Raise to · BB' && bb.amount==='100.0' && bb.value==='1000' &&
      bb.manualUnit==='chips' && bb.manualLabel==='Raise to total in chips',
      'Big-blind display changed the total or obscured that the manual entry is in chips: '+JSON.stringify(bb));
    await click(actorPage, '[data-chip-display-toggle]');
    await evaluate(actorPage, tableId => {
      const original=window.fetch.bind(window);
      window.fetch=async function(input, init) {
        const response=await original(input, init);
        if (new URL(String(input),location.origin).pathname!=='/poker/api/tables/'+tableId ||
            (init?.method || 'GET').toUpperCase()!=='GET' || !response.ok) return response;
        const payload=await response.clone().json(), view=payload.table || payload;
        view.board=['A','K','Q','J','T'].map(rank=>({rank,suit:'hearts'}));
        view.street='river';view.pot=12345;
        return new Response(JSON.stringify(payload),{status:response.status,headers:{'Content-Type':'application/json'}});
      };
      document.dispatchEvent(new Event('visibilitychange'));
    }, String(created.id));
    await wait(actorPage, () => document.querySelectorAll('#board-cards .playing-card').length===5 &&
      document.querySelector('#pot-amount').textContent==='12,345');
    for (const [width,height] of [[1366,768],[390,844],[360,740],[320,568],[768,1024],[667,375],[844,390]]) {
      await actorPage.resize(width,height);await sleep(250);
      const geometry=await evaluate(actorPage, () => {
        const pot=document.querySelector('#pot-display'),r=pot.getBoundingClientRect();
        const collides=node=>{const n=node.getBoundingClientRect(),s=getComputedStyle(node);return s.visibility!=='hidden'&&s.display!=='none'&&r.left<n.right-1&&r.right>n.left+1&&r.top<n.bottom-1&&r.bottom>n.top+1;};
        return {collisions:[...document.querySelectorAll('#seat-grid .seat-card[data-player-id],#board-cards .playing-card,#street-label')].filter(collides).map(n=>n.id||n.className),
          fits:pot.scrollWidth<=pot.clientWidth+1, inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight};
      });
      assert(geometry.fits && geometry.inside && !geometry.collisions.length,
        'River pot collides or clips at '+width+'x'+height+': '+JSON.stringify(geometry));
      await actorPage.screenshot('betting-river-'+width+'x'+height);
    }
    await evaluate(actorPage, () => {
      window.adjustmentManualRaisePosts = [];
      const original = window.fetch.bind(window);
      window.fetch = function(url, options) {
        if (String(url).includes('/poker/api/tables/') && /\/action(?:\?|$)/.test(String(url)) &&
            String(options?.method || 'GET').toUpperCase() === 'POST') {
          try { window.adjustmentManualRaisePosts.push(JSON.parse(options.body)); } catch (_) {}
        }
        return original(url, options);
      };
    });
    for (const draft of ['', 'abc', '67.5', '19', '1001']) {
      await input(actorPage, '#raise-amount-text', draft);
      const invalid = await evaluate(actorPage, () => ({
        value:document.querySelector('#raise-amount-text').value,
        invalid:document.querySelector('#raise-amount-text').getAttribute('aria-invalid'),
        preview:document.querySelector('#raise-preview-amount').textContent,
        disabled:document.querySelector('[data-action-slot="raise"]').disabled,
        posts:window.adjustmentManualRaisePosts.length,
      }));
      assert(invalid.value === draft && invalid.invalid === 'true' && invalid.preview === '—' && invalid.disabled && invalid.posts === 0,
        'An empty, malformed, fractional, or out-of-range manual amount must remain visibly invalid and unsendable: ' + JSON.stringify(invalid));
      await evaluate(actorPage, () => {
        const button = document.querySelector('[data-action-slot="raise"]');
        button.disabled = false;
        button.click();
      });
      await sleep(80);
      const rejected = await evaluate(actorPage, () => ({posts:window.adjustmentManualRaisePosts.length}));
      assert(rejected.posts === 0, 'Invalid manual raise draft submitted stale slider value: ' + JSON.stringify({draft,rejected}));
    }
    const exactTotal = 67;
    await evaluate(actorPage, amount => {
      const manual = document.querySelector('#raise-amount-text');
      manual.focus();
      manual.value = String(amount);
      manual.dispatchEvent(new Event('input', {bubbles:true}));
    }, exactTotal);
    const manualPreview = await evaluate(actorPage, () => ({
      typed:document.querySelector('#raise-amount-text').value,
      slider:Number(document.querySelector('#raise-amount').value),
      preview:document.querySelector('#raise-preview-amount').textContent,
      disabled:document.querySelector('[data-action-slot="raise"]').disabled,
    }));
    assert(manualPreview.typed === String(exactTotal) && manualPreview.slider === exactTotal &&
      manualPreview.preview.replaceAll(',', '') === String(exactTotal) && !manualPreview.disabled,
      'A valid manual whole-chip total did not synchronize with the preview and slider: ' + JSON.stringify(manualPreview));
    const turnBeforeManualRaise = (await request(presetPath, actorUser)).turn_version;
    await click(actorPage, '[data-action-slot="raise"]');
    let submittedTurn = turnBeforeManualRaise;
    for (let attempt = 0; attempt < 80 && submittedTurn <= turnBeforeManualRaise; attempt++) {
      await sleep(100);
      submittedTurn = (await request(presetPath, actorUser)).turn_version;
    }
    const sentManualRaise = await evaluate(actorPage, () => window.adjustmentManualRaisePosts.slice());
    assert(submittedTurn > turnBeforeManualRaise && sentManualRaise.length === 1 &&
      sentManualRaise[0].amount === exactTotal && ['bet','raise'].includes(sentManualRaise[0].action),
      'Clicking Raise did not submit the exact manually typed total: ' + JSON.stringify({turnBeforeManualRaise,submittedTurn,sentManualRaise}));
    await wait(actorPage, target => {
      const manual = document.querySelector('#raise-amount-text');
      return manual.disabled && manual.value !== String(target);
    }, exactTotal);
    const resetDraft = await evaluate(actorPage, () => ({
      value:document.querySelector('#raise-amount-text').value,
      disabled:document.querySelector('#raise-amount-text').disabled,
      focused:document.activeElement === document.querySelector('#raise-amount-text'),
    }));
    assert(resetDraft.disabled && resetDraft.value !== String(exactTotal),
      'A focused manual amount must reset when the turn token changes: ' + JSON.stringify(resetDraft));
    console.log('Betting displays passed: nine players at seven viewports, active Fold styling, chips input fit, trusted sizing drags and keys, focused-draft polling, invalid-draft safety, exact manual submission and turn reset, all-in total, and big-blind units.');
    return;
  }

  // Desktop mouse-wheel input is exercised separately from the 320px mobile preset layout.
  await actorPage.resize(1280, 900);
  await sleep(180);
  await input(actorPage, '#raise-amount', 50);
  await evaluate(actorPage, () => {
    window.adjustmentActionPosts = 0;
    const original = window.fetch.bind(window);
    window.fetch = function(url, options) {
      if (String(url).includes('/poker/api/tables/') && /\/action(?:\?|$)/.test(String(url)) &&
          String(options?.method || 'GET').toUpperCase() === 'POST') window.adjustmentActionPosts += 1;
      return original(url, options);
    };
    document.activeElement?.blur();
  });
  const feltPoint = await evaluate(actorPage, () => {
    const r = document.querySelector('#felt').getBoundingClientRect();
    const x=r.left + r.width * .5, y=r.top + r.height * .42;
    const target=document.elementFromPoint(x,y);
    return {x,y,viewport:[innerWidth,innerHeight],felt:[r.left,r.top,r.right,r.bottom],
      focused:document.hasFocus(),visibility:document.visibilityState,
      hit:target ? {tag:target.tagName,id:target.id,className:String(target.className||'')} : null};
  });
  await evaluate(actorPage, () => {
    window.adjustmentsWheelEvents = 0;
    window.addEventListener('wheel', () => window.adjustmentsWheelEvents++, {capture:true,once:true});
    window.adjustmentLastWheelPrevented = null;
    document.addEventListener('wheel', event => { window.adjustmentLastWheelPrevented = event.defaultPrevented; }, {once:true});
  });
  await actorPage.wheelAt(feltPoint.x, feltPoint.y, -120, 0, 12);
  const wheelResult = await evaluate(actorPage, () => {
    const input = document.querySelector('#raise-amount');
    return {
      before: 50,
      after: Number(input.value),
      min: Number(input.min),
      max: Number(input.max),
      inputFocused: document.activeElement === input,
      posts: window.adjustmentActionPosts,
      wheelEvents: window.adjustmentsWheelEvents,
      responsive: true,
      visible:document.visibilityState === 'visible',
      pageFocused:document.hasFocus(),
      focusedElement: document.activeElement?.id || document.activeElement?.tagName || '',
    };
  });
  assert(wheelResult.after > wheelResult.before && wheelResult.after >= wheelResult.min &&
    wheelResult.after <= wheelResult.max && !wheelResult.inputFocused && wheelResult.posts === 0 &&
    wheelResult.wheelEvents === 1 && wheelResult.responsive && wheelResult.visible && wheelResult.pageFocused,
  'A real vertical desktop wheel with slight horizontal drift over the felt must step the legal raise amount without focus or submission: ' + JSON.stringify(wheelResult));
  await actorPage.wheelAt(feltPoint.x, feltPoint.y, -20, 0, 80);
  const horizontalWheelDraft = await evaluate(actorPage, () => ({
    value:Number(document.querySelector('#raise-amount').value), posts:window.adjustmentActionPosts,
  }));
  assert(horizontalWheelDraft.value === wheelResult.after && horizontalWheelDraft.posts === 0,
    'A horizontally dominant wheel gesture over the felt must not change the betting draft: ' + JSON.stringify(horizontalWheelDraft));

  if (wheelTargetsOnly) {
    await evaluate(actorPage, tablePath => {
      const original = window.fetch.bind(window);
      window.fetch = async function(input, init) {
        const response = await original(input, init);
        if (new URL(String(input), location.origin).pathname !== '/poker/api' + tablePath ||
            (init?.method || 'GET').toUpperCase() !== 'GET' || !response.ok) return response;
        const payload = await response.clone().json();
        const view = payload.table || payload;
        view.board = ['A','K','Q','J','T'].map(rank => ({rank,suit:'hearts'}));
        view.pot = 12345;
        return new Response(JSON.stringify(payload), {status:response.status,headers:{'Content-Type':'application/json'}});
      };
      document.dispatchEvent(new Event('visibilitychange'));
    }, presetPath);
    await wait(actorPage, () => document.querySelectorAll('#board-cards .playing-card').length === 5 &&
      document.querySelector('#pot-amount').textContent === '12,345');
    const wheelTargets = await evaluate(actorPage, () => {
      const point = (selector, label) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {label,x,y,selector,tag:hit?.tagName || '',id:hit?.id || '',className:String(hit?.className || ''),
          button:Boolean(hit?.closest('button')),inFelt:Boolean(hit?.closest('#felt')),
          inAction:Boolean(hit?.closest('#action-panel'))};
      };
      const surface = document.querySelector('#table-surface');
      const surfaceRect = surface.getBoundingClientRect();
      let margin = null;
      for (let y = Math.ceil(surfaceRect.top + 1); y < surfaceRect.bottom - 1 && !margin; y += 8) {
        for (let x = Math.ceil(surfaceRect.left + 1); x < surfaceRect.right - 1; x += 8) {
          const hit = document.elementFromPoint(x, y);
          if (hit && surface.contains(hit) && !hit.closest('#felt, #action-panel, button, a, input')) {
            margin = {label:'table-surface margin',x,y,tag:hit.tagName,id:hit.id || '',className:String(hit.className || ''),
              inFelt:Boolean(hit.closest('#felt')),inAction:Boolean(hit.closest('#action-panel'))};
            break;
          }
        }
      }
      return [
        margin,
        point('#seat-grid .seat-card.is-me .seat-avatar', 'seat avatar button'),
        point('#board-cards .playing-card', 'board card'),
        point('#pot-display strong', 'pot amount'),
        point('#seat-grid .seat-card.is-me .seat-cards .mini-card', 'hole card'),
      ];
    });
    assert(wheelTargets.length === 5 && wheelTargets.every(Boolean) &&
      !wheelTargets[0].inFelt && !wheelTargets[0].inAction && wheelTargets[1].button && wheelTargets[2].inFelt &&
      wheelTargets[3].inFelt && wheelTargets[4].inFelt,
      'Trusted wheel probes did not hit the intended table margin, avatar button, board, pot, and hole-card elements: ' + JSON.stringify(wheelTargets));
    for (const target of wheelTargets) {
      const before = await evaluate(actorPage, () => Number(document.querySelector('#raise-amount').value));
      await evaluate(actorPage, () => {
        window.adjustmentLastWheelPrevented = null;
        document.addEventListener('wheel', event => { window.adjustmentLastWheelPrevented = event.defaultPrevented; }, {once:true});
      });
      await actorPage.wheelAt(target.x, target.y, -120, 0, 12);
      const after = await evaluate(actorPage, () => ({
        value:Number(document.querySelector('#raise-amount').value),
        min:Number(document.querySelector('#raise-amount').min),
        max:Number(document.querySelector('#raise-amount').max),
        posts:window.adjustmentActionPosts,
        inputFocused:document.activeElement === document.querySelector('#raise-amount'),
        prevented:window.adjustmentLastWheelPrevented,
      }));
      assert(after.value > before && after.value >= after.min && after.value <= after.max &&
        after.posts === 0 && !after.inputFocused && after.prevented === true,
        'Vertical wheel over ' + target.label + ' did not safely adjust the raise draft: ' + JSON.stringify({target,before,after}));
    }
    const controls = await evaluate(actorPage, () => [
      '#action-panel [data-raise-preset]', '#raise-amount-text'
    ].map(selector => {
      const node = document.querySelector(selector), rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return {selector,x,y};
    }));
    for (const control of controls) {
      const before = await evaluate(actorPage, () => Number(document.querySelector('#raise-amount').value));
      await actorPage.wheelAt(control.x, control.y, -120);
      const after = await evaluate(actorPage, () => ({value:Number(document.querySelector('#raise-amount').value),posts:window.adjustmentActionPosts}));
      assert(after.value === before && after.posts === 0,
        'Wheel over an interactive betting control changed the draft: ' + JSON.stringify({control,before,after}));
    }
    await click(actorPage, '#chat-button');
    await wait(actorPage, visible, '#chat-panel:not([hidden]) #chat-messages');
    const chatPoint = await evaluate(actorPage, () => {
      const node = document.querySelector('#chat-messages'), rect = node.getBoundingClientRect();
      document.addEventListener('wheel', event => {
        if (event.target.closest('#chat-panel')) window.adjustmentChatWheelPrevented = event.defaultPrevented;
      }, {once:true});
      window.adjustmentChatWheelPrevented = null;
      return {x:rect.left + rect.width / 2,y:rect.top + rect.height / 2};
    });
    const chatDraftBefore = await evaluate(actorPage, () => Number(document.querySelector('#raise-amount').value));
    await actorPage.wheelAt(chatPoint.x, chatPoint.y, -120);
    const chatWheel = await evaluate(actorPage, () => ({
      value:Number(document.querySelector('#raise-amount').value),
      posts:window.adjustmentActionPosts,
      prevented:window.adjustmentChatWheelPrevented,
    }));
    assert(chatWheel.value === chatDraftBefore && chatWheel.posts === 0 && chatWheel.prevented === false,
      'Wheel over chat must retain its native behavior and leave the raise draft alone: ' + JSON.stringify(chatWheel));
    console.log('Gameplay wheel targets passed: ' + JSON.stringify(wheelTargets));
    return;
  }

  await actorPage.resize(320, 568);
  await sleep(180);
  await click(actorPage, '#chat-button');
  await wait(actorPage, visible, '#chat-panel:not([hidden]) #chat-input');
  await request(presetPath + '/chat', host, {text:'drawer-first-' + stamp});
  await request(presetPath + '/chat', guest, {text:'drawer-second-' + stamp});
  await request(presetPath + '/chat', third, {text:'drawer-latest-' + stamp});
  await wait(actorPage, text => document.querySelector('#chat-messages')?.textContent.includes(text),
    'drawer-latest-' + stamp);
  const chatLayout = await evaluate(actorPage, () => {
    const hidden = selector => {
      const node = document.querySelector(selector);
      return !node || node.hidden || getComputedStyle(node).display === 'none' ||
        getComputedStyle(node).visibility === 'hidden' || node.getClientRects().length === 0;
    };
    return {
      inlineChatAbsent:!document.querySelector('#chat-topline,#chat-preview,#chat-quick-form,#chat-quick-input'),
      chatButtonInMenu:document.querySelector('#chat-button')?.closest('#table-menu')===document.querySelector('#table-menu'),
      panelVisible:!document.querySelector('#chat-panel').hidden,
      latest:document.querySelector('#chat-messages').textContent,
    };
  });
  assert(chatLayout.inlineChatAbsent && chatLayout.chatButtonInMenu &&
    chatLayout.panelVisible && chatLayout.latest.includes('drawer-latest-' + stamp),
  'Menu-only chat must keep the complete live drawer available without an inline preview/composer: ' + JSON.stringify(chatLayout));
  const chatMessage = 'drawer-enter-' + stamp;
  await evaluate(actorPage, text => {
    window.adjustmentsChatPosts = [];
    const field = document.querySelector('#chat-input');
    field.value = text;
    field.dispatchEvent(new Event('input', {bubbles:true}));
    field.focus({preventScroll:true});
    const original = window.fetch.bind(window);
    window.fetch = async function(url, options) {
      if (String(url).includes('/poker/api/tables/') && /\/chat(?:\?|$)/.test(String(url)) &&
          String(options?.method || 'GET').toUpperCase() === 'POST') {
        window.adjustmentsChatPosts.push(options?.body || '');
      }
      return original(url, options);
    };
  }, chatMessage);
  await actorPage.pressEnter();
  await wait(actorPage, text =>
    document.querySelector('#chat-messages')?.textContent.includes(text) &&
      document.querySelector('#chat-input')?.value === '',
  chatMessage);
  assert(await evaluate(actorPage, text =>
    window.adjustmentsChatPosts.length === 1 && window.adjustmentsChatPosts[0].includes(text),
  chatMessage),'Chat drawer Enter did not send exactly one message.');
  await actorPage.pressEscape();
  await wait(actorPage, () => document.querySelector('#chat-panel')?.hidden === true);
  await actorPage.screenshot('chat-drawer-320x568');

  const beforeAllIn = await evaluate(actorPage, () => {
    const rect = selector => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        bounds: [r.left, r.top, r.right, r.bottom],
        hidden: Boolean(node.hidden),
        display: style.display,
        position: style.position,
        zIndex: style.zIndex,
        className: String(node.className || ''),
      };
    };
    const seat = document.querySelector('#seat-grid .seat-card:not(.is-me)[data-player-id]');
    const r = seat.getBoundingClientRect();
    const cards = seat.querySelector('.seat-cards').getBoundingClientRect();
    const relativeIndex = Number(seat.dataset.relativeSeat);
    const seatCount = Number(document.querySelector('#felt').dataset.seatCount);
    return {
      playerId: seat.dataset.playerId,
      seatNo: seat.dataset.seatNo,
      seatDomIndex: [...document.querySelectorAll('#seat-grid .seat-card')].indexOf(seat),
      relativeIndex,
      idealAngleDegrees: ((90 + relativeIndex * 360 / seatCount) % 360 + 360) % 360,
      seatCount,
      seat: [r.left, r.top, r.right, r.bottom],
      cards: [cards.left, cards.top, cards.right, cards.bottom],
      miniCards: [...seat.querySelectorAll('.seat-cards .mini-card')].map(node => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {left:box.left,top:box.top,width:box.width,height:box.height,
          centerX:box.left+box.width/2,centerY:box.top+box.height/2,
          visible:style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0,
          back:node.classList.contains('back')};
      }),
      centerX: r.left + r.width / 2,
      cardsCenterX: cards.left + cards.width / 2,
      viewport: [innerWidth, innerHeight],
      geometry: {
        tableSurface: rect('#table-surface') || rect('.table-surface'),
        felt: rect('#felt'),
        seatGrid: rect('#seat-grid'),
        boardCenter: rect('#board-center') || rect('.board-center'),
        boardCaption: rect('#board-caption'),
        boardCards: rect('#board-cards'),
        pot: rect('#pot-display'),
        blindStrip: rect('#blind-strip'),
        street: rect('#street-label'),
        actionPanel: rect('#action-panel'),
        chatPanel: rect('#chat-panel'),
        pauseButton: rect('#pause-button'),
        runtimeSettingsButton: rect('#runtime-settings-button'),
        pausedBanner: rect('#paused-banner'),
        announcementBanner: rect('#announcement-banner'),
        blindAnnouncement: rect('#blind-announcement'),
      },
    };
  });
  assert(beforeAllIn.miniCards.length === 2 && beforeAllIn.miniCards.every(card => card.visible && card.back),
    'Opponent must show two visible card backs before all-in exposure: ' + JSON.stringify(beforeAllIn.miniCards));
  await actorPage.screenshot('top-opponent-before-allin-320');
  await otherPage.screenshot('top-opponent-before-allin-390');
  const raiseMax = await evaluate(actorPage, () => Number(document.querySelector('#raise-amount').max));
  await input(actorPage, '#raise-amount', raiseMax);
  await click(actorPage, '#action-controls [data-poker-action="raise_to"]');
  await wait(otherPage, () => {
    const button = document.querySelector('#action-controls [data-poker-action="call"]');
    return button?.offsetWidth && !button.disabled;
  });
  await click(otherPage, '#action-controls [data-poker-action="call"]');
  for (const page of [actorPage, otherPage]) await waitLong(page, visible, '#seat-grid .seat-card:not(.is-me) .seat-equity:not(.is-empty)');
  for (const [index, page] of [actorPage, otherPage].entries()) {
    await page.screenshot(index === 0 ? 'top-opponent-allin-odds-320' : 'top-opponent-allin-odds-390');
  }
  const afterAllIn = await evaluate(actorPage, () => {
    const rect = selector => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        bounds: [r.left, r.top, r.right, r.bottom],
        hidden: Boolean(node.hidden),
        display: style.display,
        position: style.position,
        zIndex: style.zIndex,
        className: String(node.className || ''),
      };
    };
    const seat = document.querySelector('#seat-grid .seat-card:not(.is-me)[data-player-id]');
    const r = seat.getBoundingClientRect();
    const cards = seat.querySelector('.seat-cards').getBoundingClientRect();
    const odds = seat.querySelector('.seat-equity:not(.is-empty)').getBoundingClientRect();
    const felt = document.querySelector('#felt').getBoundingClientRect();
    const relativeIndex = Number(seat.dataset.relativeSeat);
    const seatCount = Number(document.querySelector('#felt').dataset.seatCount);
    const point = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      const chain = [];
      for (let node = hit; node && chain.length < 5; node = node.parentElement) {
        chain.push({
          tag: node.tagName.toLowerCase(),
          id: node.id || '',
          className: String(node.className || ''),
        });
      }
      return chain;
    };
    return {
      playerId: seat.dataset.playerId,
      seatNo: seat.dataset.seatNo,
      seatDomIndex: [...document.querySelectorAll('#seat-grid .seat-card')].indexOf(seat),
      relativeIndex,
      idealAngleDegrees: ((90 + relativeIndex * 360 / seatCount) % 360 + 360) % 360,
      seatCount,
      seat: [r.left, r.top, r.right, r.bottom],
      centerX: r.left + r.width / 2,
      cards: [cards.left, cards.top, cards.right, cards.bottom],
      miniCards: [...seat.querySelectorAll('.seat-cards .mini-card')].map(node => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {left:box.left,top:box.top,width:box.width,height:box.height,
          centerX:box.left+box.width/2,centerY:box.top+box.height/2,
          visible:style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0,
          back:node.classList.contains('back')};
      }),
      cardsCenterX: cards.left + cards.width / 2,
      odds: [odds.left, odds.top, odds.right, odds.bottom],
      felt: [felt.left, felt.top, felt.right, felt.bottom],
      viewport: [innerWidth, innerHeight],
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      scrollY:window.scrollY,
      verticalOverflow:document.documentElement.scrollHeight > innerHeight + 1,
      geometry: {
        tableSurface: rect('#table-surface') || rect('.table-surface'),
        felt: rect('#felt'),
        seatGrid: rect('#seat-grid'),
        boardCenter: rect('#board-center') || rect('.board-center'),
        boardCaption: rect('#board-caption'),
        boardCards: rect('#board-cards'),
        pot: rect('#pot-display'),
        blindStrip: rect('#blind-strip'),
        street: rect('#street-label'),
        actionPanel: rect('#action-panel'),
        chatPanel: rect('#chat-panel'),
        pauseButton: rect('#pause-button'),
        runtimeSettingsButton: rect('#runtime-settings-button'),
        pausedBanner: rect('#paused-banner'),
        announcementBanner: rect('#announcement-banner'),
        blindAnnouncement: rect('#blind-announcement'),
      },
      visibleSeats: [...document.querySelectorAll('#seat-grid .seat-card')].map(node => {
        const bounds = element => {
          if (!element) return null;
          const r = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return style.display === 'none' || r.width <= 0 || r.height <= 0
            ? null
            : [r.left, r.top, r.right, r.bottom];
        };
        return {
          playerId: node.dataset.playerId,
          seatNo: node.dataset.seatNo,
          relativeIndex: Number(node.dataset.relativeSeat),
          hero: node.classList.contains('is-me'),
          seat: bounds(node),
          cards: bounds(node.querySelector('.seat-cards')),
          odds: bounds(node.querySelector('.seat-equity:not(.is-empty)')),
        };
      }),
      seatBlockerOverlaps: (() => {
        const asBox = node => {
          if (!node) return null;
          const r = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          if (style.display === 'none' || r.width <= 0 || r.height <= 0) return null;
          return [r.left, r.top, r.right, r.bottom];
        };
        const blockers = [
          ['board-cards', document.querySelector('#board-cards')],
          ['pot', document.querySelector('#pot-display')],
          ['blind-strip', document.querySelector('#blind-strip')],
          ['street', document.querySelector('#street-label')],
        ].map(([name, node]) => ({name, box: asBox(node)})).filter(item => item.box);
        const overlaps = [];
        const seats = [...document.querySelectorAll('#seat-grid .seat-card')];
        for (const node of seats) {
          const components = [
            ['seat', node],
            ['cards', node.querySelector('.seat-cards')],
            ['equity', node.querySelector('.seat-equity:not(.is-empty)')],
            ...[...node.querySelectorAll('.seat-local-markers .seat-action, .seat-local-markers .seat-turn-clock, .seat-local-markers .seat-wager')]
              .map((marker,index) => ['marker ' + index, marker]),
          ];
          const dealerChip = node.querySelector(':scope > .dealer-marker');
          if (dealerChip) components.push(['dealer chip', dealerChip]);
          for (const [part, element] of components) {
            const box = asBox(element);
            if (!box) continue;
            for (const blocker of blockers) {
              if (box[0] < blocker.box[2] && box[2] > blocker.box[0] &&
                  box[1] < blocker.box[3] && box[3] > blocker.box[1]) {
                overlaps.push({
                  playerId: node.dataset.playerId,
                  seatNo: node.dataset.seatNo,
                  relativeIndex: node.dataset.relativeSeat,
                  hero: node.classList.contains('is-me'),
                  part,
                  blocker: blocker.name,
                  box,
                  blockerBox: blocker.box,
                });
              }
            }
          }
        }
        return overlaps;
      })(),
      markerAssociationIssues: (() => {
        const issues=[];
        for (const marker of document.querySelectorAll('#seat-grid .seat-local-markers .seat-action, #seat-grid .seat-local-markers .seat-turn-clock, #seat-grid .seat-local-markers .seat-wager')) {
          const owner=marker.closest('.seat-card[data-seat-no]'), lane=marker.closest('.seat-local-markers');
          if (!owner || !lane?.contains(marker)) issues.push({type:String(marker.className),reason:'outside owner lane'});
          const declared=marker.getAttribute('data-seat-no') || marker.getAttribute('data-action-seat') || marker.getAttribute('data-marker-seat');
          if (declared && owner?.dataset.seatNo !== declared) issues.push({type:String(marker.className),reason:'owner seat mismatch',declared,actual:owner?.dataset.seatNo});
          const box=node=>{if(!node)return null;const style=getComputedStyle(node),r=node.getBoundingClientRect();if(style.display==='none'||style.visibility==='hidden'||r.width<=0||r.height<=0)return null;return [r.left,r.top,r.right,r.bottom];};
          const markerBox=box(marker), ownerBox=box(owner), cardsBox=box(owner?.querySelector('.seat-cards'));
          if (markerBox && ownerBox && (markerBox[0]<ownerBox[0]-1 || markerBox[1]<ownerBox[1]-1 || markerBox[2]>ownerBox[2]+1 || markerBox[3]>ownerBox[3]+1)) issues.push({type:String(marker.className),reason:'outside seat bounds'});
          if (markerBox && cardsBox && markerBox[0]<cardsBox[2] && markerBox[2]>cardsBox[0] && markerBox[1]<cardsBox[3] && markerBox[3]>cardsBox[1]) issues.push({type:String(marker.className),reason:'overlaps hole cards'});
        }
        return issues;
      })(),
      oddsHitAtCenter: point(odds.left + odds.width / 2, odds.top + odds.height / 2),
      oddsHitNearBottom: point(odds.left + odds.width / 2, Math.min(innerHeight - 1, odds.bottom - 1)),
    };
  });
  const shifted = Math.abs(beforeAllIn.centerX - afterAllIn.centerX) > 1 ||
    Math.abs(beforeAllIn.seat[1] - afterAllIn.seat[1]) > 1 ||
    Math.abs(beforeAllIn.cardsCenterX - afterAllIn.cardsCenterX) > 1 ||
    Math.abs(beforeAllIn.cards[1] - afterAllIn.cards[1]) > 1;
  const internalCardShift = beforeAllIn.miniCards.length !== 2 || afterAllIn.miniCards.length !== 2 ||
    beforeAllIn.miniCards.some(card => !card.visible || !card.back) ||
    afterAllIn.miniCards.some((card, index) => !card.visible || card.back ||
      Math.abs(card.centerX - beforeAllIn.miniCards[index].centerX) > 1 ||
      Math.abs(card.centerY - beforeAllIn.miniCards[index].centerY) > 1);
  const escaped = afterAllIn.odds[0] < afterAllIn.felt[0] - 1 ||
    afterAllIn.odds[2] > afterAllIn.felt[2] + 1 ||
    afterAllIn.odds[1] < afterAllIn.felt[1] - 1 ||
    afterAllIn.odds[3] > afterAllIn.felt[3] + 1 ||
    afterAllIn.overflow || afterAllIn.scrollY > 1 || afterAllIn.verticalOverflow;
  if (shifted || internalCardShift) layoutFailures.push(
    'Heads-up opponent card bounds or card faces moved when all-in odds appeared: ' +
    JSON.stringify({beforeAllIn, afterAllIn}));
  if (escaped) layoutFailures.push(
    'All-in odds escaped the felt bounds or caused page overflow: ' +
    JSON.stringify({beforeAllIn, afterAllIn}));
  if (afterAllIn.seatBlockerOverlaps.length || afterAllIn.markerAssociationIssues.length) layoutFailures.push(
    'Seat content or local markers overlap blockers or leave their associated seat: ' +
    JSON.stringify({overlaps:afterAllIn.seatBlockerOverlaps,markerAssociationIssues:afterAllIn.markerAssociationIssues}));
  console.log('320px all-in geometry diagnostics: ' +
    JSON.stringify({before: beforeAllIn, after: afterAllIn}));
  console.log('320px shared presets and chat drawer, plus desktop focus-free wheel, pass; strict odds geometry is deferred to the suite end.');
  await actorPage.screenshot('heads-up-full-320');
  const pauseConfig = {
    name: 'Adjustments pause ' + stamp,
    starting_stack: 1000,
    small_blind: 5,
    big_blind: 10,
    level_minutes: 79,
    turn_seconds: 3,
    buy_in: 10,
    payout_percentages: [100],
  };
  const pauseCreated = await request('/tables', host, pauseConfig);
  const pausePath = '/tables/' + pauseCreated.id;
  await request(pausePath + '/bots', admin, {seat_no: 1});
  await Promise.all([openTable(one, pauseConfig.name), openTable(two, pauseConfig.name)]);
  await evaluate(one, () => {
    window.adjustmentsPauseTimer = window.setInterval(() => {
      const actorId = document.querySelector('#seat-grid .seat-card.is-acting')?.dataset.playerId || '';
      if (actorId.startsWith('bot:')) {
        const pause = document.querySelector('#pause-button');
        if (pause && !pause.hidden && !pause.disabled) {
          window.clearInterval(window.adjustmentsPauseTimer);
          window.adjustmentsPauseTimer = 0;
          pause.click();
        }
        return;
      }
      const action = document.querySelector(
        '#action-controls [data-poker-action="call"]:not([disabled]), ' +
        '#action-controls [data-poker-action="check"]:not([disabled])'
      );
      if (action && !window.adjustmentsActed) {
        window.adjustmentsActed = true;
        action.click();
        window.setTimeout(() => { window.adjustmentsActed = false; }, 200);
      }
    }, 20);
  });
  await click(one, '#start-button');
  await waitLong(one, () => document.querySelector('#pause-button')?.textContent === 'Resume game');
  await openTable(two, pauseConfig.name);
  const guestPauseControl = await evaluate(two, () => document.querySelector('#pause-button')?.hidden === true);
  assert(guestPauseControl, 'A non-host can see the host pause control.');
  await wait(one, visible, '#runtime-settings-button:not([hidden])');
  await click(one, '#runtime-settings-button');
  await wait(one, visible, '#table-settings-form:not([hidden])');
  const runtimeControls = await evaluate(one, () => ({
    mode: document.querySelector('#table-settings-form').dataset.mode,
    economicsHidden: ['#settings-buy-in', '#settings-payout', '#settings-max-seats',
      '#settings-starting-stack', '#settings-small-blind', '#settings-big-blind']
      .every(selector => {
        const node = document.querySelector(selector);
        return !node || node.closest('[data-lobby-only]')?.hidden || node.disabled;
      }),
    timingEnabled: ['#settings-level-minutes', '#settings-turn-seconds']
      .every(selector => document.querySelector(selector) && !document.querySelector(selector).disabled),
  }));
  assert(runtimeControls.mode === 'runtime' && runtimeControls.economicsHidden && runtimeControls.timingEnabled,
    'Paused runtime settings must expose timing only: ' + JSON.stringify(runtimeControls));

  async function saveRuntimeAt(width, height, selector, value, screenshot, settingKey) {
    await one.resize(width, height);
    const formOpen = await evaluate(one, () =>
      !document.querySelector('#table-settings-form').hidden);
    if (!formOpen) {
      await click(one, '#runtime-settings-button');
      await wait(one, visible, '#table-settings-form:not([hidden])');
    }
    await waitLong(one, query => {
      const field = document.querySelector(query);
      return field && !field.disabled;
    }, selector);
    await input(one, selector, value);
    await evaluate(one, () => document.querySelector('#save-settings-button').scrollIntoView({block: 'center'}));
    await sleep(120);
    const control = await evaluate(one, query => {
      const node = document.querySelector('#save-settings-button');
      const r = node.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        disabled: node.disabled,
        fieldDisabled: document.querySelector(query).disabled,
        targetValue: document.querySelector(query).value,
        formHidden: document.querySelector('#table-settings-form').hidden,
        lockNote: document.querySelector('#settings-lock-note').textContent,
        pauseLabel: document.querySelector('#pause-button').textContent,
        rect: [r.left, r.top, r.right, r.bottom],
        viewport: [innerWidth, innerHeight],
        reachable: r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
          r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 &&
          (hit === node || node.contains(hit)),
      };
    }, selector);
    assert(!control.disabled && !control.fieldDisabled && control.reachable,
      'Save settings is not reachable at ' + width + 'x' + height + ': ' + JSON.stringify(control));
    await one.screenshot(screenshot);
    await click(one, '#save-settings-button');
    await waitForConfig(pausePath, settingKey, value);
  }
  await saveRuntimeAt(320, 568, '#settings-turn-seconds', 4, 'runtime-save-320x568', 'turn_seconds');
  await saveRuntimeAt(390, 844, '#settings-level-minutes', 0.5,
    'runtime-save-390x844', 'level_minutes');
  let pausedView = await request(pausePath, host);
  assert(pausedView.paused && pausedView.config.turn_seconds === 4 &&
    pausedView.config.level_minutes === 0.5,
  'Paused pacing changes did not save to the active table: ' + JSON.stringify(pausedView.config));
  const pausedSnapshot = {
    hand: pausedView.hand_no,
    actor: pausedView.actor_id,
    turn: pausedView.turn_version,
    log: pausedView.action_log.length,
    stacks: pausedView.seats.map(seat => seat.stack),
    timer: pausedView.turn_deadline - pausedView.server_now,
  };
  const pausedBlindCountdown = await wait(one, () => {
    const value=document.querySelector('#blind-level-countdown')?.textContent.trim() || '';
    return /^\d{1,3}:\d{2}$/.test(value) ? value : false;
  });
  await sleep(4200);
  pausedView = await request(pausePath, host);
  assert(pausedView.paused && pausedView.hand_no === pausedSnapshot.hand &&
    pausedView.actor_id === pausedSnapshot.actor && pausedView.turn_version === pausedSnapshot.turn &&
    pausedView.action_log.length === pausedSnapshot.log &&
    JSON.stringify(pausedView.seats.map(seat => seat.stack)) === JSON.stringify(pausedSnapshot.stacks) &&
    Math.abs((pausedView.turn_deadline - pausedView.server_now) - pausedSnapshot.timer) < 0.35,
  'Bot/action/shot-clock state advanced while the host pause was active: ' + JSON.stringify({pausedSnapshot, pausedView}));
  const pausedBlindCountdownAfter = await evaluate(one, () => document.querySelector('#blind-level-countdown')?.textContent.trim() || '');
  assert(pausedBlindCountdownAfter === pausedBlindCountdown,
    'Blind-level countdown moved while the game was paused: ' + pausedBlindCountdown + ' to ' + pausedBlindCountdownAfter);
  assert(pausedView.actor_id && String(pausedView.actor_id).startsWith('bot:'),
    'Pause fixture did not stop on the bot turn.');
  console.log('Host pause stopped the bot turn and shot clock; mobile runtime Save worked at 320x568 and 390x844.');

  const blindConfig = {
    name: 'Adjustments blind announcement ' + stamp,
    starting_stack: 1000,
    small_blind: 5,
    big_blind: 10,
    level_minutes: 0.1,
    turn_seconds: 3600,
    buy_in: 10,
    payout_percentages: [60, 25, 15],
  };
  await request('/admin/config', admin, {
    runout_seconds:1, showdown_seconds:0,
    blind_announcement_seconds:8, elimination_announcement_seconds:5,
  });
  const blindCreated = await request('/tables', host, blindConfig);
  const blindPath = '/tables/' + blindCreated.id;
  await request(blindPath + '/seat', guest, {seat_no: 1});
  await request(blindPath + '/seat', third, {seat_no: 2});
  await request(blindPath + '/start', host, {});
  await Promise.all([openTable(one, blindConfig.name), openTable(two, blindConfig.name)]);
  let blindView = await request(blindPath, host);
  const untilBlindDeadline = blindView.blinds.next_level_at * 1000 - Date.now();
  if (untilBlindDeadline > 0) await sleep(untilBlindDeadline + 150);
  blindView = await request(blindPath, host);
  assert(blindView.blinds.level === 1 && blindView.street !== 'showdown',
    'The short blind fixture did not wait out level 1 during its live hand: ' + JSON.stringify({
      level:blindView.blinds.level,street:blindView.street,nextLevel:blindView.blinds.next_level_at
    }));
  let folds = 0;
  while (blindView.street !== 'showdown' && folds < 3) {
    const actor = [host, guest, third].find(user => user.player.id === blindView.actor_id);
    assert(actor, 'Blind announcement hand has an unknown actor: ' + blindView.actor_id);
    blindView = await request(blindPath + '/action', actor, {
      action: 'fold',
      expected_hand: blindView.hand_no,
      expected_turn_version: blindView.turn_version,
    });
    folds += 1;
  }
  assert(blindView.street === 'showdown',
    'The blind-boundary hand did not reach showdown: ' + JSON.stringify({
      street:blindView.street,hand:blindView.hand_no,blind:blindView.blinds
    }));
  const boundaryHand = blindView.hand_no;
  const boundaryDeadline = blindView.next_hand_at;
  for (let attempt = 0; attempt < 80 && !blindView.blind_announcement; attempt++) {
    await sleep(100);
    blindView = await request(blindPath, host);
    assert(blindView.hand_no === boundaryHand && blindView.street === 'showdown',
      'A new hand started before the blind announcement became active: ' + JSON.stringify({
        before:boundaryHand,after:blindView.hand_no,street:blindView.street
      }));
  }
  assert(blindView.blind_announcement,
    'The queued blind boundary announcement never became active: ' + JSON.stringify(blindView));
  assert(blindView.next_hand_at >= boundaryDeadline &&
    blindView.config.blind_announcement_seconds === 8 &&
    blindView.next_hand_at >= blindView.blind_announcement.until,
  'Blind announcement duration did not hold the next deal: ' + JSON.stringify({
    config: blindView.config,
    next_hand_at: blindView.next_hand_at,
    announcement: blindView.blind_announcement,
  }));
  await waitLong(one, visible, '#blind-announcement:not([hidden])');
  await one.reload();
  await waitLong(one, visible, '#app-panel');
  const blindReconnected = await evaluate(one, name =>
    document.querySelector('#view-table-name')?.textContent === name &&
      !document.querySelector('#blind-announcement')?.hidden,
  blindConfig.name);
  if (!blindReconnected) await openTable(one, blindConfig.name);
  await waitLong(one, () => document.querySelector('#blind-announcement')?.offsetWidth > 0);
  await one.screenshot('blind-announcement-after-reload');
  const restoredBlind = await request(blindPath, host);
  assert(restoredBlind.blind_announcement && restoredBlind.blind_announcement.until > restoredBlind.server_now,
    'Blind announcement did not persist through the reconnect window.');
  console.log('Short blind level held its next hand and restored the configured announcement after reload.');

  const finalConfig = {
    name: 'Adjustments final announcement ' + stamp,
    starting_stack: 100,
    small_blind: 5,
    big_blind: 10,
    level_minutes: 79,
    turn_seconds: 3600,
    buy_in: 10,
    payout_percentages: [60, 40],
  };
  await request('/admin/config', admin, {
    runout_seconds:1, showdown_seconds:0,
    blind_announcement_seconds:0, elimination_announcement_seconds:12,
  });
  const finalCreated = await request('/tables', host, finalConfig);
  const finalPath = '/tables/' + finalCreated.id;
  await request(finalPath + '/seat', guest, {seat_no: 1});
  const finalStarted = await request(finalPath + '/start', host, {});
  await Promise.all([openTable(one, finalConfig.name), openTable(two, finalConfig.name)]);
  const finalActorUser = [host, guest].find(user => user.player.id === finalStarted.actor_id);
  assert(finalActorUser, 'Final all-in began with an unknown actor.');
  const finalActorPage = finalActorUser === host ? one : two;
  const finalOtherPage = finalActorPage === one ? two : one;
  await Promise.all([one.resize(390, 844), two.resize(390, 844)]);
  await wait(finalActorPage, visible, '#action-panel:not([hidden]) #raise-amount:enabled');
  const allInAmount = await evaluate(finalActorPage, () => Number(document.querySelector('#raise-amount').max));
  await input(finalActorPage, '#raise-amount', allInAmount);
  await click(finalActorPage, '#action-controls [data-poker-action="raise_to"]');
  await wait(finalOtherPage, () => {
    const button = document.querySelector('#action-controls [data-poker-action="call"]');
    return button?.offsetWidth && !button.disabled;
  });
  await click(finalOtherPage, '#action-controls [data-poker-action="call"]');
  await waitLong(one, visible, '#announcement-banner:not([hidden])');
  await waitLong(two, visible, '#announcement-banner:not([hidden])');
  const finalView = await request(finalPath, host);
  assert(finalView.status === 'completed' && finalView.elimination_announcement &&
    finalView.config.elimination_announcement_seconds === 12 &&
    finalView.elimination_announcement.until - finalView.server_now > 7,
  'Final elimination announcement did not retain the configured delay: ' + JSON.stringify({
    status: finalView.status,
    config: finalView.config,
    announcement: finalView.elimination_announcement,
    server_now: finalView.server_now,
  }));
  const heldResults = await evaluate(one, () => ({
    banner: !document.querySelector('#announcement-banner').hidden,
    panelHidden: document.querySelector('#results-panel').hidden,
    reopenHidden: document.querySelector('#reopen-results-button').hidden,
  }));
  assert(heldResults.banner && heldResults.panelHidden && heldResults.reopenHidden,
    'Final standings appeared before the elimination announcement ended: ' + JSON.stringify(heldResults));
  await one.reload();
  await waitLong(one, visible, '#app-panel');
  const finalReconnected = await evaluate(one, name =>
    document.querySelector('#view-table-name')?.textContent === name &&
      !document.querySelector('#announcement-banner')?.hidden,
  finalConfig.name);
  if (!finalReconnected) await openTable(one, finalConfig.name);
  await waitLong(one, visible, '#announcement-banner:not([hidden])');
  await one.screenshot('final-elimination-after-reload');
  const reloadedResults = await evaluate(one, () => ({
    banner: !document.querySelector('#announcement-banner').hidden,
    panelHidden: document.querySelector('#results-panel').hidden,
    reopenHidden: document.querySelector('#reopen-results-button').hidden,
  }));
  assert(reloadedResults.banner && reloadedResults.panelHidden && reloadedResults.reopenHidden,
    'Final announcement or standings hold did not survive reload: ' + JSON.stringify(reloadedResults));
  await waitLong(one, () => {
    const panel = document.querySelector('#results-panel');
    const reopen = document.querySelector('#reopen-results-button');
    return (panel && !panel.hidden) || (reopen && !reopen.hidden);
  });
  await one.screenshot('final-standings-after-announcement');
  console.log('Blind and elimination announcements persisted through reconnect; final standings waited for the configured hold.');
  if (layoutFailures.length) throw Error('Strict heads-up geometry gate failed:\n' + layoutFailures.join('\n'));
}
