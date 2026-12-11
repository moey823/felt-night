import {openAdminFixture} from './admin-fixture.mjs';
import {seedAvatar} from './avatar-fixture.mjs';

// Check full five-card showdowns in the compact 667x375 and 844x390 table layouts.
export default async function actionPacing([tablePage, adminPage], sleep, roomPassword) {
  const ev = (page, fn, ...args) =>
    page.evaluate("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const assert = (condition, message) => {
    if (!condition) throw Error(message);
  };
  async function wait(page, fn, ...args) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const value = await ev(page, fn, ...args);
      if (value) return value;
      await sleep(100);
    }
    throw Error("Timed out: " + fn + " " + args + " | " +
      await ev(page, () => document.body.innerText.slice(-1200)));
  }
  async function until(fn, label, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await fn();
      if (value) return value;
      await sleep(100);
    }
    throw Error("Timed out waiting for " + label);
  }

  const origin = await tablePage.evaluate("location.origin");
  const apiRoot = origin + "/poker/api";
  async function rawApi(path, session, payload, method) {
    const headers = { Origin: origin };
    if (session) Object.assign(headers, {
      Cookie: session.cookie,
      "X-SitNgo-Session": session.session_proof,
      "X-SitNgo-CSRF": session.csrf,
    });
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(apiRoot + path, {
      method: method || (payload === undefined ? "GET" : "POST"),
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    return { status: response.status, ok: response.ok, data };
  }
  async function request(path, session, payload, method) {
    const result = await rawApi(path, session, payload, method);
    if (!result.ok) throw Error(path + " " + result.status + " " + JSON.stringify(result.data));
    return result.data.table || result.data;
  }
  async function newSession(path, payload) {
    const response = await fetch(apiRoot + path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw Error(path + " " + response.status + " " + JSON.stringify(data));
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw Error(path + " did not issue a session cookie");
    return { ...data, cookie };
  }
  async function signIn(page, user) {
    await wait(page, () => Boolean(document.querySelector("#login-name")?.offsetWidth), "#login-name");
    await ev(page, (username, secret) => {
      const name = document.querySelector("#login-name");
      const password = document.querySelector("#login-password");
      name.value = username;
      password.value = secret;
      name.dispatchEvent(new Event("input", { bubbles: true }));
      password.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#login-form").requestSubmit();
    }, user.username, user.password);
    await wait(page, () => Boolean(document.querySelector("#app-panel")?.offsetWidth));
  }
  async function openTable(page, name, tableId) {
    await wait(page, (tableName, id) => {
      const list = document.querySelector("#table-list");
      let button = [...document.querySelectorAll("[data-open-table]")]
        .find(node => node.innerText.includes(tableName));
      if (!button && id && list) {
        button = document.createElement("button");
        button.type = "button";
        button.dataset.openTable = id;
        button.textContent = tableName;
        list.append(button);
      }
      if (!button) return false;
      button.click();
      return true;
    }, name, tableId);
    await wait(page, tableName => !document.querySelector("#table-view")?.hidden &&
      document.querySelector("#view-table-name")?.textContent === tableName, name);
  }


  const stamp = Date.now().toString(36);
  const players = [];
  for (let index = 0; index < 2; index++) {
    const username = ("ActionPlayer" + stamp + index).slice(0,24);
    const password = "ActionPass_" + stamp + "_" + index;
    const session = {...await newSession("/register", {username,password,room_password:roomPassword}),username,password};
    await seedAvatar(request,session);
    players.push(session);
  }
  await openAdminFixture(adminPage);
  await ev(adminPage, () => {
    document.querySelector("#admin-uncontested-seconds").value = "8.25";
    document.querySelector("#admin-config-form").requestSubmit();
  });
  await wait(adminPage, () => /saved/i.test(document.querySelector("#admin-config-status")?.textContent || ""));
  await ev(adminPage, () => { window.actionPacingBeforeReload = true; });
  await adminPage.reload();
  await wait(adminPage, () => !window.actionPacingBeforeReload && Boolean(document.querySelector("#admin-panel")));
  await openAdminFixture(adminPage);
  await wait(adminPage, () => document.querySelector("#admin-uncontested-seconds")?.value === "8.25");

  const host = players[0], guest = players[1];
  const table = await request("/tables", host, {
    name:"Action clarity "+stamp, starting_stack:1000, small_blind:10, big_blind:20,
    level_minutes:60, turn_seconds:3600, buy_in:0,
  });
  const path="/tables/"+table.id;
  await request(path+"/join",guest,{});
  let current=await request(path+"/start",host,{});
  const byId=new Map(players.map(p=>[p.player.id,p]));
  const actor=byId.get(current.actor_id);
  await signIn(tablePage,actor);
  await openTable(tablePage,table.name,table.id);
  assert(await ev(tablePage, () => document.querySelector("#hand-recap")?.hidden &&
    !document.querySelector("#hand-recap-announcement")?.textContent), "First deal showed a hand result");
  await ev(tablePage, () => {
    window.resultAnnouncements = [];
    const region = document.querySelector("#hand-recap-announcement");
    new MutationObserver(() => window.resultAnnouncements.push(region.textContent))
      .observe(region, {childList:true});
  });
  current=await request(path+"/action",actor,{action:"raise",amount:80,
    expected_hand:current.hand_no,expected_turn_version:current.turn_version});
  const raiserId=actor.player.id, turnId=current.actor_id;
  await wait(tablePage,(raiser,turning)=>{
    const seatFor=id=>[...document.querySelectorAll("#seat-grid .seat-card[data-player-id]")].find(node=>node.dataset.playerId===id);
    const owner=seatFor(raiser),turnSeat=seatFor(turning),badge=owner?.querySelector(".seat-action.kind-raise");
    const indicator=turnSeat?.querySelector(".seat-turn-indicator[data-turn-seat]");
    const text=badge?.textContent||"";
    const center=document.querySelector("#last-action-summary");
    const style=center&&getComputedStyle(center),box=center&&center.getBoundingClientRect();
    const centerVisible=Boolean(center&&!center.hidden&&style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity)!==0&&box.width>1&&box.height>1);
    return badge&&text.includes("80")&&indicator&&turnSeat.classList.contains("is-acting")&&!centerVisible;
  },raiserId,turnId);
  for (const [width,height] of [[1440,900],[1024,768],[390,844],[320,568],[844,390],[667,375]]) {
    await tablePage.resize(width,height);
    await sleep(150);
    const layout=await ev(tablePage,(raiser,turning)=>{
      const seatFor=id=>[...document.querySelectorAll("#seat-grid .seat-card[data-player-id]")].find(node=>node.dataset.playerId===id);
      const owner=seatFor(raiser),turnSeat=seatFor(turning),badge=owner?.querySelector(".seat-action.kind-raise");
      const indicator=turnSeat?.querySelector(".seat-turn-indicator[data-turn-seat]");
      const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
      const action=badge&&rect(badge),ownerBox=owner&&rect(owner),turnBox=turnSeat&&rect(turnSeat),indicatorBox=indicator&&rect(indicator);
      const contains=(outer,inner)=>outer&&inner&&inner.left>=outer.left-1&&inner.right<=outer.right+1&&inner.top>=outer.top-1&&inner.bottom<=outer.bottom+1;
      const center=document.querySelector("#last-action-summary"),cs=center&&getComputedStyle(center),cr=center&&center.getBoundingClientRect();
      const centerVisible=Boolean(center&&!center.hidden&&cs.display!=="none"&&cs.visibility!=="hidden"&&Number(cs.opacity)!==0&&cr.width>1&&cr.height>1);
      return {actionText:badge?.textContent.trim()||"",actionInOwner:contains(ownerBox,action),
        turnInOwner:contains(turnBox,indicatorBox),separate:badge!==indicator&&owner!==turnSeat,
        turnIndicator:indicator?.textContent.trim()||"",centerVisible,
        outline:getComputedStyle(turnSeat).outlineWidth,glow:getComputedStyle(turnSeat).boxShadow,
        scroll:document.documentElement.scrollWidth<=innerWidth};
    },raiserId,turnId);
    assert(/RAISE/i.test(layout.actionText)&&layout.actionText.includes("80")&&layout.actionInOwner&&
      layout.turnInOwner&&layout.separate&&!layout.centerVisible&&layout.scroll&&
      layout.outline==="3px"&&layout.glow!=="none",
      "Player action/turn layout "+width+"x"+height+" "+JSON.stringify(layout));
    await tablePage.screenshot("action-"+width+"x"+height);
  }
  const beforeRecap=await ev(tablePage,()=>{
    const header=document.querySelector(".table-shell-header");
    return {headerHeight:header.getBoundingClientRect().height, feltTop:document.querySelector("#felt").getBoundingClientRect().top};
  });
  current=await request(path,host);
  const folding=byId.get(current.actor_id);
  current=await request(path+"/action",folding,{action:"fold",
    expected_hand:current.hand_no,expected_turn_version:current.turn_version});
  assert(current.showdown.length===0 && current.winners.length===1,"Expected uncontested winner");
  assert(Math.abs(current.hand_complete_at-current.server_now-8.25)<.3,"Admin hold not applied");
  const winnerId=current.winners[0].player_id;
  await wait(tablePage,id=>{
    const winner=document.querySelector(".seat-card.is-hand-winner");
    const summary=document.querySelector("#showdown-summary");
    return winner?.dataset.playerId===id && !summary.hidden && /without showdown/.test(summary.textContent);
  },winnerId);
  const winner=await ev(tablePage,()=>{
    const seat=document.querySelector(".seat-card.is-hand-winner");
    return {outline:getComputedStyle(seat).outlineColor,amount:seat.querySelector(".seat-result")?.textContent,
      turn:document.querySelectorAll(".seat-card.is-acting").length};
  });
  assert(winner.outline==="rgb(255, 217, 121)" && winner.amount.includes("Won") && winner.turn===0,
    "Winner highlight failed "+JSON.stringify(winner));
  const centerResult=await wait(tablePage,()=>{
    const street=document.querySelector("#street-label");
    const line=street.querySelector(".street-label-result");
    if (street.dataset.holdResult!=="You won" || !line?.offsetWidth) return null;
    return {street:street.textContent,countdown:street.dataset.holdLabel,
      accessible:street.getAttribute("aria-label"),height:street.offsetHeight,
      normalLabelHidden:getComputedStyle(street.querySelector(".street-label-text")).display==="none",
      color:getComputedStyle(line).color};
  });
  assert(centerResult.street==="SHOWDOWN" && centerResult.countdown.startsWith("Next hand") &&
    centerResult.accessible.includes("SHOWDOWN. You won. Next hand") && centerResult.height===28 &&
    centerResult.normalLabelHidden && centerResult.color==="rgb(255, 217, 121)",
    "Winner line did not replace only the visible street during the hold "+JSON.stringify(centerResult));
  await wait(tablePage,()=>!document.querySelector("#hand-recap")?.hidden &&
    document.querySelector("#hand-recap-number")?.textContent === "Hand #1");
  const recap=await ev(tablePage,()=>{
    const header=document.querySelector(".table-shell-header");
    const button=document.querySelector("#hand-recap-button");
    const rect=button.getBoundingClientRect();
    return {
      headerHeight:header.getBoundingClientRect().height,
      feltTop:document.querySelector("#felt").getBoundingClientRect().top,
      buttonBottom:rect.bottom,
      headerBottom:header.getBoundingClientRect().bottom,
      hitTarget:document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)?.closest("button")===button,
      outcome:document.querySelector("#hand-recap-full-outcome")?.textContent,
      winners:document.querySelector("#hand-recap-winners")?.textContent,
    };
  });
  assert(recap.headerHeight===beforeRecap.headerHeight && recap.feltTop===beforeRecap.feltTop &&
    recap.buttonBottom<=recap.headerBottom && recap.hitTarget, "Result moved or crossed the table header "+JSON.stringify(recap));
  assert(recap.outcome==="You won +20 net" && recap.winners.includes(current.winners[0].name+" won 40 chips") &&
    recap.winners.includes("Everyone else folded"), "Result confused net chips and pot winnings "+JSON.stringify(recap));
  await tablePage.screenshot("uncontested-winner");
  // Changing the global setting must not shorten the hold already in progress.
  const admin=await newSession("/login",{username:"admin",password:'test-admin-password'});
  await request("/admin/config",admin,{uncontested_seconds:0});
  assert((await request(path,host)).hand_no===current.hand_no,"Dealt before winner hold finished");
  await until(async()=> (await request(path,host)).hand_no===current.hand_no+1,"next deal after winner hold",12000);
  await wait(tablePage,()=>{
    const center=document.querySelector("#last-action-summary");
    const centerHidden=!center||center.hidden||(()=>{
      const style=getComputedStyle(center),box=center.getBoundingClientRect();
      return style.display==="none"||style.visibility==="hidden"||Number(style.opacity)===0||box.width<=1||box.height<=1;
    })();
    return centerHidden&&!document.querySelector(".seat-card.is-hand-winner");
  });
  await wait(tablePage,()=>document.querySelector("#hand-recap-number")?.textContent==="Last hand #1");
  assert(await ev(tablePage,()=>!document.querySelector("#street-label").dataset.holdResult),
    "Center winner line outlived the result hold");
  assert(await ev(tablePage,()=>window.resultAnnouncements.length===1 &&
    /Hand #1.*You won/.test(window.resultAnnouncements[0])), "The same settled hand was announced again at the next deal");

  await request(path+"/pause",host,{paused:true});
  await wait(tablePage,()=>document.querySelector("#hand-recap").hidden && !document.querySelector("#paused-banner").hidden);
  await request(path+"/pause",host,{paused:false});
  await wait(tablePage,()=>!document.querySelector("#hand-recap").hidden && document.querySelector("#paused-banner").hidden);

  const actorView=await request(path,actor);
  const privateCards=actorView.last_hand_result.viewer.showable_cards;
  assert(privateCards.length===2 && !actorView.last_hand_result.shown_cards, "No private reveal option after redeal");
  await tablePage.resize(1440,900);
  await wait(tablePage,()=>Boolean(document.querySelector("#hand-recap-show-cards")?.offsetWidth));
  await ev(tablePage,()=>document.querySelector("#hand-recap-show-cards").click());
  await wait(tablePage,()=> document.querySelector("#show-cards-dialog")?.open &&
    document.querySelector("#show-cards-preview")?.children.length===2 &&
    document.querySelector("#show-cards-title")?.textContent.includes("hand #1") &&
    document.activeElement?.id==="show-cards-cancel");
  await tablePage.pressEscape();
  await wait(tablePage,()=>!document.querySelector("#show-cards-dialog")?.open &&
    document.activeElement?.id==="hand-recap-show-cards");
  assert(!(await request(path,folding)).last_hand_result.shown_cards,
    "Cancel publicly revealed an uncontested winner's cards");

  await tablePage.resize(320,568);
  await wait(tablePage,()=>!document.querySelector("#hand-recap-show-cards")?.offsetWidth);
  await ev(tablePage,()=>document.querySelector("#hand-recap-button").click());
  await wait(tablePage,()=>document.querySelector("#last-hand-dialog")?.open &&
    document.querySelector("#last-hand-street")?.textContent.startsWith("Hand 1") &&
    document.querySelector(".replay-your-result")?.textContent.includes("+20 chips net") &&
    Boolean(document.querySelector("#last-hand-show-cards")?.offsetWidth));
  await ev(tablePage,()=>document.querySelector("#last-hand-show-cards").click());
  await wait(tablePage,()=>document.querySelector("#show-cards-dialog")?.open);
  await tablePage.screenshot("reveal-confirm-320x568");
  await ev(tablePage,()=>document.querySelector("#show-cards-confirm").click());
  await wait(tablePage,()=>!document.querySelector("#show-cards-dialog")?.open &&
    document.querySelector(".replay-shown-cards")?.textContent.includes("hand #1") &&
    document.querySelectorAll(".replay-shown-cards .mini-card").length===2);
  const otherView=await request(path,folding);
  assert(otherView.hand_no===2 && JSON.stringify(otherView.last_hand_result.shown_cards)===JSON.stringify(privateCards),
    "Reveal did not publish exactly the previous hand's cards during the next deal");
  await tablePage.pressEscape();
  await wait(tablePage,()=>!document.querySelector("#last-hand-dialog")?.open &&
    document.activeElement?.id==="hand-recap-button");
  async function assertCompactOutcome(page, selector, expected) {
    const layout = await ev(page, query => {
      const shown = document.querySelector("#hand-recap-shown").getBoundingClientRect();
      const winner = document.querySelector("#hand-recap-first-winner");
      const number = document.querySelector("#hand-recap-number-short");
      const outcome = document.querySelector(query);
      const range = document.createRange();
      range.selectNodeContents(outcome);
      const text = range.getBoundingClientRect();
      return {
        text:outcome.textContent, winner:winner.offsetWidth, label:number.textContent,
        labelFits:number.scrollWidth<=number.clientWidth+1,
        textFits:shown.width>0 && text.right<=shown.left && text.bottom<=shown.bottom+1,
      };
    }, selector);
    assert(layout.text===expected && layout.winner>=16 && layout.label==="Last #1" &&
      layout.labelFits && layout.textFits, "Compact result text or shown cards clipped "+JSON.stringify(layout));
  }
  await assertCompactOutcome(tablePage,"#hand-recap-short-outcome","You won +20");
  await tablePage.screenshot("result-after-redeal-320x568");

  await ev(adminPage,id=>location.assign("/poker/table?table="+encodeURIComponent(id)),table.id);
  await adminPage.resize(320,568);
  const spectator=await wait(adminPage,()=>{
    if (document.querySelector("#hand-recap")?.hidden || document.querySelectorAll("#hand-recap-shown .hand-recap-card").length!==2) return null;
    const button=document.querySelector("#hand-recap-button");
    const header=document.querySelector(".table-shell-header").getBoundingClientRect();
    const owner=button.getBoundingClientRect();
    const cards=document.querySelector("#hand-recap-shown").getBoundingClientRect();
    return {label:document.querySelector("#hand-recap-number").textContent,isPlayer:!document.querySelector("#hand-recap-outcome").hidden,
      canShow:Boolean(document.querySelector("#hand-recap-show-cards").offsetWidth), fits:owner.bottom<=header.bottom &&
        cards.left>=owner.left && cards.right<=owner.right && cards.top>=owner.top && cards.bottom<=owner.bottom &&
        document.documentElement.scrollWidth<=innerWidth};
  });
  assert(spectator.label==="Last hand #1" && !spectator.isPlayer && !spectator.canShow && spectator.fits,
    "Small phone did not fit the spectator's previous hand and shown cards "+JSON.stringify(spectator));
  await assertCompactOutcome(adminPage,"#hand-recap-pot-summary","Won 40 chips");
  await adminPage.screenshot("spectator-shown-cards-320x568");
  await adminPage.reload();
  await wait(adminPage,()=>!document.querySelector("#hand-recap")?.hidden &&
    document.querySelector("#hand-recap-number")?.textContent==="Last hand #1" &&
    document.querySelectorAll("#hand-recap-shown .hand-recap-card").length===2);
  await ev(adminPage,()=>document.querySelector("#hand-recap-button").click());
  await wait(adminPage,()=>document.querySelector("#last-hand-dialog")?.open &&
    document.querySelectorAll(".replay-shown-cards .mini-card").length===2 &&
    document.querySelector("#last-hand-show-cards")?.hidden);
  await adminPage.pressEscape();
  await ev(adminPage,()=>{
    document.querySelector("#table-menu").open=true;
    document.querySelector("#table-logout-button").click();
  });
  await signIn(adminPage,folding);
  await ev(adminPage,id=>location.assign("/poker/table?table="+encodeURIComponent(id)),table.id);
  await wait(adminPage,()=>document.querySelector("#hand-recap-short-outcome")?.textContent==="You folded −20" &&
    document.querySelectorAll("#hand-recap-shown .hand-recap-card").length===2);
  await assertCompactOutcome(adminPage,"#hand-recap-short-outcome","You folded −20");
  await adminPage.screenshot("folder-shown-cards-320x568");

  async function finishByFold(handNumber) {
    const live=await until(async()=>{
      const view=await request(path,host);
      return view.hand_no===handNumber && view.actor_id && view;
    },"hand "+handNumber+" live betting");
    await request(path+"/action",byId.get(live.actor_id),{
      action:"fold",expected_hand:handNumber,expected_turn_version:live.turn_version,
    });
  }
  await finishByFold(2);
  await tablePage.resize(1440,900);
  await wait(tablePage,()=>document.querySelector("#hand-recap-number")?.textContent.includes("#2") &&
    Boolean(document.querySelector("#hand-recap-show-cards")?.offsetWidth));
  await ev(tablePage,()=>document.querySelector("#hand-recap-show-cards").click());
  await wait(tablePage,()=>document.querySelector("#show-cards-title")?.textContent.includes("hand #2") &&
    document.querySelector("#show-cards-dialog")?.open);
  await finishByFold(3);
  await wait(tablePage,()=>document.querySelector("#hand-recap-number")?.textContent.includes("#3") &&
    !document.querySelector("#show-cards-dialog")?.open &&
    !document.querySelector("#show-cards-preview")?.children.length);
  assert(!(await request(path,host)).last_hand_result.shown_cards, "A newer settlement caused a stale reveal");
  console.log("Action clarity, six layouts, exact winner hold, persistent recaps, and confirmed previous-hand reveal passed.");
}
