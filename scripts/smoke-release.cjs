// Launch the real portable with isolated retained data; no installation/screenshots.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createQuotaStateStore } = require('../src/store');
const { readManualUsage } = require('../src/manual-usage-store');
const { ASSET_PREFIX } = require('../src/brand');
const root = path.resolve(__dirname, '..'), pkg = require('../package.json');
const output = path.resolve(process.env.CQM_RELEASE_DIR || path.join(root, 'release'));
const profile = fs.mkdtempSync(path.join(process.env.CQM_PROBE_DIR || os.tmpdir(), 'shirotide-release-'));
const seed = path.resolve(process.env.CQM_PREVIEW_PROFILE || path.join(root, '.tmp-ui/preview-profile'));
const source = path.join(seed, 'quota-state.json');
const stateFile = path.join(profile, 'quota-state.json');
const sourceBytes = fs.readFileSync(source);
assert.ok(sourceBytes.length <= 64 * 1024 * 1024);
fs.writeFileSync(stateFile, sourceBytes);
const fingerprint = state => JSON.stringify([state.tokenCostSnapshot, state.taskPerformanceRecords,
  state.receivedResetHistory, state.consumedResetHistory, state.codexClientUpdateHistory, state.communityResetHistory]);
const first = createQuotaStateStore(stateFile), expected = fingerprint(first.data);
first.set('releaseAudit', true, { forceBackup: true });
assert.equal(fingerprint(createQuotaStateStore(stateFile).data), expected);
fs.writeFileSync(stateFile, '{}');
assert.equal(fingerprint(createQuotaStateStore(stateFile).data), expected);
for (const name of ['manual-usage.json', 'manual-usage.json.bak']) {
  if (fs.existsSync(path.join(seed, name))) fs.copyFileSync(path.join(seed, name), path.join(profile, name));
}
const manualBefore = readManualUsage(path.join(profile, 'manual-usage.json'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh', alwaysOnTop: false,
  desktopWindow: { x: 60, y: 30, width: 1200, height: 800 }, desktopSettingsVersion: 2, closeBehavior: 'tray',
  petMode: false, petSettings: { sound: false } }));
const exe = path.join(output, `${ASSET_PREFIX}-${pkg.version}-portable-x64.exe`);
const mainPort = 9355;
const launch = () => spawn(exe, [`--user-data-dir=${profile}`, `--inspect=${mainPort}`], { windowsHide: true, stdio: 'ignore' });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, socket, sequence = 0, owned = false;
async function connect() {
  for (let attempt = 0; attempt < 160; attempt++) {
    try {
      const target = (await (await fetch(`http://127.0.0.1:${mainPort}/json/list`)).json())[0];
      if (target) {
        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
        await delay(1000); return;
      }
    } catch {}
    await delay(250);
  }
  throw Error('Isolated portable did not start');
}
function evaluate(expression) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Runtime gate timed out')), 30000);
    const handler = event => {
      const m = JSON.parse(event.data); if (m.id !== id) return;
      clearTimeout(timer); socket.removeEventListener('message', handler);
      if (m.error || m.result?.exceptionDetails) reject(Error((m.error?.message || m.result.exceptionDetails.exception?.description)+' during '+expression.slice(0,110)));
      else resolve(m.result?.result?.value);
    };
    socket.addEventListener('message', handler);
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: expression.includes("async"), returnByValue: true } }));
  });
}
const infoExpression = `(()=>{const load=process.mainModule.require.bind(process.mainModule);const {app,BrowserWindow}=load('electron');const w=BrowserWindow.getAllWindows().find(w=>/renderer\\/index\\.html$/.test(w.webContents.getURL()));if(!w)return null;w.webContents.setBackgroundThrottling(false);const p=w.webContents.getLastWebPreferences();return {pid:process.pid,packaged:app.isPackaged,version:app.getVersion(),profile:app.getPath('userData'),executable:process.execPath,bounds:w.getBounds(),maximum:w.getMaximumSize(),minimized:w.isMinimized(),sandbox:p.sandbox,contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,asar:load('node:crypto').createHash('sha256').update(load('original-fs').readFileSync(load('node:path').join(process.resourcesPath,'app.asar'))).digest('hex')}})()`;
const inRenderer = source => evaluate(`globalThis.__releaseRendererGate=(async()=>{const {BrowserWindow}=process.mainModule.require('electron');const w=BrowserWindow.getAllWindows().find(w=>/renderer\\/index\\.html$/.test(w.webContents.getURL()));return w.webContents.executeJavaScript(${JSON.stringify(source)})})()`);
const inPet = source => evaluate(`globalThis.__releasePetGate=(async()=>{const {BrowserWindow}=process.mainModule.require('electron');const w=BrowserWindow.getAllWindows().find(w=>/pet\\/index\\.html$/.test(w.webContents.getURL()));return w.webContents.executeJavaScript(${JSON.stringify(source)})})()`);
async function shutdown() {
  await evaluate("setTimeout(()=>process.mainModule.require('electron').app.quit(),50);true");
  socket.close(); socket = null; owned = false;
  for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${mainPort}/json/list`); } catch { return; } await delay(100); }
  throw Error('Isolated portable did not quit');
}
(async()=>{
  try {
    child = launch(); await connect();
    let native;
    for (let i = 0; i < 100; i++) { native = await evaluate(infoExpression).catch(error=>{if(error.message.includes("Promise was collected"))return null;throw error;}); if (native) break; await delay(100); }
    assert.equal(native.version, pkg.version); assert.equal(native.packaged, true);
    assert.equal(path.resolve(native.profile), path.resolve(profile)); owned = true;
    assert.ok(native.sandbox && native.contextIsolation && !native.nodeIntegration);
    console.log(JSON.stringify({bounds:native.bounds,maximum:native.maximum,minimized:native.minimized}));
    // Electron/Windows may round outer/min-max bounds by a few DIPs at fractional scaling.
    assert.ok(native.maximum[0]<=1204 && native.maximum[1]<=804);
    assert.ok(Math.abs(native.bounds.width-native.maximum[0])<=2 && Math.abs(native.bounds.height-native.maximum[1])<=2);
    assert.equal(native.asar, require(path.join(output,`verified-artifacts-${pkg.version}.json`)).asarSha256);
    let ready = false;
    for (let i = 0; i < 120; i++) { ready = await inRenderer("typeof workbenchReady !== 'undefined' && workbenchReady"); if (ready) break; await delay(150); }
    assert.ok(ready);
    console.log('Portable version/ASAR gate passed');
    const manualBridge = 'Object.keys(window.codexMonitor).filter(key => /ManualUsage/.test(key))';
    assert.deepEqual(await inRenderer(manualBridge), []);
    // Observe a real initial refresh before installing task fixtures. The live
    // worker may otherwise replace their cards while the modal animation runs.
    let snapshotReady=false;
    for(let i=0;i<240;i++){
      snapshotReady=await inRenderer("Boolean(latestSnapshot) && !elements.refreshButton.classList.contains('is-spinning') && elements.loadingLayer.classList.contains('is-hidden')");
      if(snapshotReady)break;await delay(250);
    }
    assert.ok(snapshotReady,'Initial quota refresh did not finish');
    if (process.argv.includes('--startup-only')) {
      if (process.argv.includes('--reconnect')) {
        const refresh = await inRenderer(`(async () => {
          const previous = latestSnapshot.checkedAt, start = performance.now();
          document.getElementById("checkConnection").click();
          const spinning = () => elements.refreshButton.classList.contains("is-spinning");
          while (spinning() && performance.now() - start < 18000) await new Promise(resolve => setTimeout(resolve, 50));
          return { updated: latestSnapshot.checkedAt > previous, online: latestSnapshot.online,
            elapsedMs: Math.round(performance.now() - start), finished: !spinning() };
        })()`);
        console.log({ refresh });
        assert.ok(refresh.updated && refresh.finished, 'Manual quota refresh did not return a new snapshot');
      }
      const live = await inRenderer(`(()=>{
        const cost = latestSnapshot.tokenCost;
        const channels = [...new Set((cost?.models || []).map(row => ModelExplorer.route(row)))];
        return { channels, models: cost?.models?.length, tasks: activeTaskRecords.totalTaskCount,
          online: latestSnapshot.online, page: document.querySelector('.workspace-page:not([hidden])')?.dataset.page,
          pending: cost?.scanProgress?.pendingFiles, newVersion: elements.appVersion.textContent };
      })()`);
      console.log({ live, manualEntries: manualBefore.entries.length });
      await shutdown();
      const saved = JSON.parse(fs.readFileSync(stateFile));
      assert.equal(live.newVersion, 'V' + pkg.version);
      assert.ok(live.page && live.models && live.channels.length);
      assert.ok(saved.taskHistorySnapshot.totalTaskCount >= first.data.taskHistorySnapshot.totalTaskCount);
      assert.equal(saved.tokenCostSnapshot.ledgerGeneration, first.data.tokenCostSnapshot.ledgerGeneration);
      assert.deepEqual(readManualUsage(path.join(profile,'manual-usage.json')),manualBefore);
      console.log('Startup, retained ledger and shutdown passed');
      return;
    }
    const presentation = await inRenderer(`(async()=>{
      unsubscribeSnapshot?.();unsubscribeTasks?.();
      const original={tasks:activeTasks,pending:pendingTasks,available:activeTasksAvailable,language};
      for(const node of document.querySelectorAll('[aria-modal="true"]'))if(!node.hidden){cancelSecondaryModalTransition(node);node.hidden=true;}
      secondaryModalQueue.length=0;setWorkspaceInert(false);
      const task={id:'release-layout',projectName:'Shirotide task',startedAt:Date.now()/1000-30,elapsedSeconds:30,estimatedCostUsd:.12,models:[{model:'gpt-6.2-sol',inputTokens:1000,cachedInputTokens:800,outputTokens:100,estimatedCostUsd:.12}],telemetry:{serviceTier:'Standard'}};
      pendingTasks=[];
      const results=[];
      for(const locale of ['zh','en']){
        language=locale;applyLanguage();Workbench.navigate('overview','main',{focus:false});
        lastStreamingTiming=null;lastMeasuredFirstToken=null;
        const pending={...task,id:'release-pending',outcome:'completed',endedAt:task.startedAt,completedAt:Date.now()-30000};
        renderActiveTasks({available:true,tasks:[task],latestTask:task,pendingTasks:[pending,{...pending,id:'release-other'},{...pending,id:'release-overflow'}],
          lastMeasuredFirstToken:{ms:305000,endedAt:task.startedAt,projectName:pending.projectName}});
        const rows=[...elements.activeTaskPreviewList.querySelectorAll('.active-task-preview-row')];
        const quotaHeading=elements.quotaSection.previousElementSibling.getBoundingClientRect();
        const quotaGap=elements.quotaSection.getBoundingClientRect().top-quotaHeading.bottom;
        if(quotaGap<0||quotaGap>8)throw Error('Quota heading moved away from its readings');
        const stacked=getComputedStyle(document.querySelector('.queue-model-heading')).display==='none';
        for(const row of rows){
          const project=row.querySelector('.active-task-preview-identity').getBoundingClientRect();
          const model=row.querySelector('.active-task-preview-model').getBoundingClientRect();
          if((model.top>=project.bottom-1)!==stacked)throw Error('Inconsistent model/status wrapping in the task queue');
        }
        const preview=rows.length===3&&rows.slice(1).every(row=>row.classList.contains('is-completed'))&&!elements.activeTaskMoreIndicator.hidden&&
          elements.activeTaskPreviewList.getBoundingClientRect().bottom<=elements.activeTaskMoreIndicator.getBoundingClientRect().top+1;
        const timing=elements.latestTaskFirstTokenLabel.textContent===t('taskPreviousFirstToken')&&
          elements.latestTaskFirstToken.textContent===formatTaskDuration(305)&&
          elements.latestTaskStreamingDuration.textContent===t('taskTimingNotLogged')&&
          elements.latestTaskServiceTier.textContent==='Standard';
        if(!timing) throw Error(JSON.stringify({locale, first:elements.latestTaskFirstToken.textContent,
          firstLabel:elements.latestTaskFirstTokenLabel.textContent,stream:elements.latestTaskStreamingDuration.textContent,
          tier:elements.latestTaskServiceTier.textContent}));
        renderTaskPerformance({...task,telemetry:{...task.telemetry,streamingDurationMs:8400}});
        const recordedDuration=elements.latestTaskStreamingDuration.textContent==='8.4s'&&
          elements.latestTaskStreamingLabel.textContent===t('taskStreamingDuration');
        lastStreamingTiming={ms:25500,kind:'output-span',endedAt:task.startedAt,projectName:pending.projectName};
        renderTaskPerformance({...task,telemetry:{...task.telemetry,totalTokens:1100,reasoningOutputTokens:95}});
        const previousSpan=elements.latestTaskStreamingDuration.textContent==='25.5s'&&
          elements.latestTaskStreamingLabel.textContent===t('taskLastOutputSpan')&&
          elements.latestTaskTokens.title.includes(t('taskReasoningIncluded',{tokens:formatTokenCount(95)}));
        lastStreamingTiming=null;
        elements.activeTaskCard.click();
        const allTasks=document.body.dataset.tab==='all'&&elements.taskFilter.value==='all'&&
          elements.activeTaskList.querySelectorAll('.active-task-item').length===4;
        activeTasks=[{...task,telemetry:{...task.telemetry,totalTokens:1100,reasoningOutputTokens:95,
          streamingDurationKind:'output-span',streamingDurationMs:25500}},
          {...task,id:'release-layout-2',taskKind:'subagent'}];pendingTasks=[];
        Workbench.navigate('tasks','running',{focus:false});renderActiveTaskDetails();
        const cards=[...elements.activeTaskList.querySelectorAll('.active-task-item')];
        const source=cards[0].querySelector('[data-task-detail-id]');source.focus();source.click();
        await new Promise(resolve=>setTimeout(resolve,60));
        const modal=elements.taskDetailModal,dialog=modal.querySelector('.task-detail-dialog'),rect=dialog.getBoundingClientRect();
        const detailStats=[...elements.taskDetailContent.querySelectorAll('.active-task-item-stats > div')];
        const reasoningDetail=detailStats.some(node=>node.children[0].textContent===t('taskReasoningTokens')&&node.children[1].textContent===formatTokenCount(95));
        const current={locale,preview,timing,recordedDuration,previousSpan,reasoningDetail,allTasks,cards:cards.length,sameRow:Math.abs(cards[0].getBoundingClientRect().top-cards[1].getBoundingClientRect().top)<1,
          modal:!modal.hidden&&modal.getAttribute('aria-modal')==='true',centered:Math.abs(rect.left+rect.width/2-innerWidth/2)<2,
          focused:document.activeElement===elements.taskDetailClose,inert:document.querySelector('.workspace').inert,
          transition:getComputedStyle(elements.taskDetailClose).transitionDuration};
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        await new Promise(resolve=>setTimeout(resolve,350));
        current.closed=modal.hidden;current.restored=document.activeElement===source;current.unblocked=!document.querySelector('.workspace').inert;
        results.push(current);
      }
      activeTasks=original.tasks;pendingTasks=original.pending;activeTasksAvailable=original.available;language=original.language;applyLanguage();
      return results;
    })()`);
    console.log(JSON.stringify({presentation}));
    for (const row of presentation) for (const key of ['preview','timing','recordedDuration','previousSpan','reasoningDetail','allTasks','sameRow','modal','centered','focused','inert','closed','restored','unblocked']) assert.equal(row[key],true,`${row.locale}:${key}`);
    const trend = await inRenderer(`(()=>{
      const old=latestSnapshot;
      const dailyUsageBuckets=Array.from({length:35},(_,i)=>({startDate:new Date(Date.UTC(2026,9,i+1)).toISOString().slice(0,10),tokens:10000}));
      latestSnapshot={tokenUsage:{available:true,scope:'account',lifetimeTokens:350000,totalWorkDays:35,dailyUsageBuckets},
        tokenCost:{available:true,estimatedCostUsd:35,localUsage:{totalWorkDays:7},models:[{model:'gpt-6.2-sol',inputTokens:35000,
          outputTokens:0,estimatedCostUsd:35,priced:true,pricing:{vendor:'OpenAI'}}]}};
      Workbench.navigate('usage','trend',{focus:false});tokenPeriod='day';renderTokenUsageModal();
      const result={days:tokenChartSeries.length,avgTokens:elements.tokenModalDailyAverage.textContent===formatTokenCount(10000),
        avgCost:elements.tokenModalDailyCost.textContent===ledgerCost(10,false),height:elements.tokenUsageChart.getBoundingClientRect().height};
      latestSnapshot=old;return result;
    })()`);
    assert.equal(trend.days,35);
    assert.ok(trend.avgTokens && trend.avgCost && trend.height > 300, JSON.stringify(trend));
    assert.deepEqual(await inRenderer(manualBridge), []);
    console.log('Bilingual modal/ledger gate passed');
    if(process.argv.includes('--screenshots')) {
      const directory=path.join(root,'docs/screenshots');fs.mkdirSync(directory,{recursive:true});
      let screenshotReady=false;
      for(let i=0;i<240;i++) {
        screenshotReady=await inRenderer('Boolean(latestSnapshot) && elements.loadingLayer.classList.contains("is-hidden")');
        if(screenshotReady)break;await delay(250);
      }
      assert.ok(screenshotReady,'Wait for the actual workspace, not the splash');
      for(const locale of ['zh','en']) {
        await inRenderer(`(async()=>{language=${JSON.stringify(locale)};await codexMonitor.setLanguage(language);applyLanguage();Workbench.navigate('overview','main',{focus:false});syncWorkbench();})()`);
        await delay(500);
        const destination=path.join(directory,`workspace-${locale}.png`);
        await evaluate(`globalThis.__releaseCaptureGate=(async()=>{const load=process.mainModule.require.bind(process.mainModule);const w=load('electron').BrowserWindow.getAllWindows().find(w=>/renderer\\/index\\.html$/.test(w.webContents.getURL()));const shot=await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});load('node:fs').writeFileSync(${JSON.stringify(destination)},shot.toPNG());return true})()`);
      }
      for(const locale of ['zh','en']) {
        await inRenderer(`(async()=>{language=${JSON.stringify(locale)};await codexMonitor.setLanguage(language);applyLanguage();await codexMonitor.enterPetMode();})()`);
        const destination=path.join(directory,locale==='zh'?'pet-zh.png':'pet.png');
        await evaluate(`globalThis.__releaseCaptureGate=(async()=>{const load=process.mainModule.require.bind(process.mainModule);const p=load('electron').BrowserWindow.getAllWindows().find(w=>/pet\\/index/.test(w.webContents.getURL()));await p.webContents.executeJavaScript('gptPet.tap()');await new Promise(r=>setTimeout(r,300));const s=await p.webContents.executeJavaScript('gptPet.read()');const a=s.layout.actor,b=s.layout.bubble;const x=Math.floor(Math.min(a.x,b.x)-12),y=Math.floor(Math.min(a.y,b.y)-12),right=Math.ceil(Math.max(a.x+a.width,b.x+b.width)+12),bottom=Math.ceil(Math.max(a.y+a.height,b.y+b.height)+12);const shot=await p.webContents.capturePage({x,y,width:right-x,height:bottom-y},{stayHidden:true,stayAwake:true});load('node:fs').writeFileSync(${JSON.stringify(destination)},shot.toPNG());return true})()`);
      }
    }
    const speedVisual = await inRenderer(`(()=>{
      const running=activeTasks, pending=pendingTasks, savedGoals=taskGoals, savedSteps=nestedTaskSteps;
      const fixture={projectName:'Speed check',startedAt:Math.floor(Date.now()/1000)-4,elapsedSeconds:4,models:[],goalId:'goal'};
      taskGoals=[{goalId:'goal',goalStatus:'active',projectName:'Speed check',serviceTier:'Fast',goalTokensUsed:100}];
      activeTasks=[{...fixture,id:'speed-fast',threadId:'owner',telemetry:{serviceTier:'Fast',reasoningEffort:'persistent'},estimatedCostUsd:2}];
      nestedTaskSteps=[{...fixture,id:'speed-ultra',threadId:'agent',parentThreadId:'owner',parentTurnId:'speed-fast',taskKind:'subagent',
        endedAt:fixture.startedAt+3,outcome:'completed',telemetry:{serviceTier:'UltraFast'},estimatedCostUsd:6}];pendingTasks=[];
      Workbench.navigate('tasks','all',{focus:false});elements.taskFilter.value='all';renderActiveTaskDetails();
      const glyphs=elements.activeTaskList.querySelectorAll('.active-task-item .persistent-badge svg');
      if(glyphs.length!==1 || !glyphs[0].closest('.is-running') || !glyphs[0].getBBox().width)throw Error('Persistent glyph missing or inherited by child');
      renderTaskPerformance(activeTasks[0]);
      if(!elements.latestTaskIdentity.querySelector('.persistent-badge') || elements.latestTaskServiceTier.textContent!=='Fast')throw Error('Missing persistent Fast combination');
      const checks=[...elements.activeTaskList.querySelectorAll('.active-task-item')].map(card=>{
        const badge=card.querySelector('.task-speed-label'),price=card.querySelector('[data-cost-speed]');
        const particle=badge.querySelector('.speed-particles i'),style=getComputedStyle(particle);
        const origins=[...badge.querySelectorAll('.speed-particles i')].map(spark=>parseFloat(getComputedStyle(spark).left));
        const spread=(Math.max(...origins)-Math.min(...origins))/badge.firstElementChild.getBoundingClientRect().width;
        const motion=particle.getAnimations()[0];
        let accelerates=null;
        if(motion){
          const timing=motion.effect.getTiming(); motion.pause();
          // Phase-locked labels may start several cycles in. Sample a nonnegative
          // iteration during the moving part of the trail, before it fades at 68%.
          const cycleStart=timing.delay+Math.ceil(-timing.delay/timing.duration)*timing.duration;
          const xAt=fraction=>{motion.currentTime=cycleStart+timing.duration*fraction;return new DOMMatrix(getComputedStyle(particle).transform).m41;};
          const early=xAt(.12),middle=xAt(.36),late=xAt(.60);
          accelerates=middle>early && late-middle>middle-early;
        }
        renderTaskPerformance({...fixture,telemetry:{serviceTier:badge.textContent}});
        const chip=elements.taskConcurrency.nextElementSibling;
        return {label:badge.textContent,multiplier:chip.textContent,chipVisible:!chip.hidden,ink:getComputedStyle(badge.firstElementChild).backgroundImage,
          priceInk:getComputedStyle(price).backgroundImage,chipDots:chip.querySelectorAll('.speed-particles i').length,
          depth:card.closest('.task-tree-children')?.parentElement.matches('.task-tree-branch')?2:1,goal:!!card.closest('.task-tree-group'),noHandoff:!card.querySelector('[data-pending-task-action]'),
          count:badge.querySelectorAll('.speed-particles i').length,spread,round:style.borderRadius==='50%',square:style.width===style.height,accelerates,
          reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,particles:style.animationName};});
      const finishedCard=elements.activeTaskList.querySelector('.task-agent-card');
      if(finishedCard.getBoundingClientRect().height>=elements.activeTaskList.querySelector('.is-running').getBoundingClientRect().height)throw Error('agent card size');
      finishedCard.querySelector('[data-dismiss-step]').click();renderActiveTaskDetails();
      if(elements.activeTaskList.querySelector('.task-agent-card'))throw Error('dismissed child returned on refresh');
      renderTaskPerformance({...fixture,telemetry:{serviceTier:'Standard',reasoningEffort:'xhigh'}});
      if(elements.latestTaskIdentity.querySelector('.persistent-badge'))throw Error('Persistent glyph not cleared');
      if(!document.getElementById('taskPriceFactor').hidden)throw Error('standard multiplier still visible');
      activeTasks=running;pendingTasks=pending;taskGoals=savedGoals;nestedTaskSteps=savedSteps;renderActiveTaskDetails();return checks;})()`);
    assert.deepEqual(speedVisual.map(item=>item.label),['Fast','UltraFast']);
    assert.deepEqual(speedVisual.map(item=>item.depth),[1,2]);
    assert.deepEqual(speedVisual.map(item=>item.multiplier.match(/×[26]/)?.[0]),['×2','×6']);
    assert.equal(new Set(speedVisual.flatMap(item=>[item.ink,item.priceInk])).size,4);
    assert.ok(speedVisual.every(item=>item.goal && item.noHandoff && item.count===6 && item.chipDots===6 && item.spread>.8 && item.round && item.square &&
      item.chipVisible && item.ink.includes('linear-gradient') && (item.reduced || item.accelerates) && item.particles===(item.reduced?'none':'tier-particle')), JSON.stringify(speedVisual));
    assert.equal(await inRenderer('codexMonitor.enterPetMode()'),true);
    const petSqueeze = await inPet(`(async()=>{
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const button=document.getElementById('pet'), bubble=document.getElementById('bubble'), art=document.getElementById('bubbleVisual');
      const canvas=document.getElementById('petCanvas'), ctx=canvas.getContext('2d');
      const spriteHeight=()=>{
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        let top=canvas.height,bottom=-1;
        for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++)if(pixels[(y*canvas.width+x)*4+3]>100){
          top=Math.min(top,y);bottom=y;break;
        }
        return bottom<top?0:bottom-top+1;
      };
      gptPet.tap();await wait(450);
      const rest={bubble:art.getBoundingClientRect().height,button:bubble.getBoundingClientRect().height,sprite:spriteHeight()};
      button.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await wait(300);
      const pressed={bubble:art.getBoundingClientRect().height,button:bubble.getBoundingClientRect().height,sprite:spriteHeight()};
      button.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',bubbles:true}));await wait(850);
      const released=art.getBoundingClientRect().height;
      const visible=!bubble.hidden;
      bubble.click();await wait(100);const switchesToChatter=!document.getElementById('chatter').hidden;
      bubble.click();await wait(100);
      return {visible,pixels:rest.sprite>0&&pressed.sprite>0,spriteSquashed:pressed.sprite<rest.sprite*.95,
        bubbleSquashed:pressed.bubble<rest.bubble*.95,hitStable:pressed.button===rest.button,
        settled:Math.abs(released-rest.bubble)<1,clickIntact:switchesToChatter&&bubble.hidden};
    })()`);
    for (const [key, value] of Object.entries(petSqueeze)) assert.equal(value,true,`pet:${key}`);
    const topmostProbe = (demote) => evaluate(`(()=>{
      const load=process.mainModule.require.bind(process.mainModule);
      const pet=load('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes("/pet/index.html"));
      const user=load('koffi').load('user32.dll'), hwnd=pet.getNativeWindowHandle().readBigUInt64LE(0);
      if (${demote}) user.func('bool SetWindowPos(void *, void *, int, int, int, int, uint32_t)')(hwnd,BigInt.asUintN(64,-2n),0,0,0,0,0x213);
      return Boolean(user.func('long GetWindowLongW(void *, int)')(hwnd,-20)&8);
    })()`);
    assert.equal(await topmostProbe(false),true);
    assert.equal(await topmostProbe(true),false);
    await delay(350);
    assert.equal(await topmostProbe(false),true,'Windows demotion should be repaired');
    const ordering = await evaluate(`(async()=>{
      const load=process.mainModule.require.bind(process.mainModule),e=load('electron');
      const logic=load(load('node:path').join(e.app.getAppPath(),'src/codex-window-focus.js'));
      const pet=e.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/pet/index.html'));
      const hwnd=pet.getNativeWindowHandle().readBigUInt64LE(0),user=load('koffi').load('user32.dll');
      const position=user.func('bool SetWindowPos(void *, void *, int, int, int, int, uint32_t)');
      const rect=user.func('bool GetWindowRect(void *, _Out_ int32_t *)'),style=user.func('long GetWindowLongW(void *, int)');
      const target=logic.selectCodexWindow(logic.listCodexWindows());
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      let real=null;
      if(target && !target.iconic){
        const box=Buffer.alloc(16);rect(target.hwnd,box);
        position(hwnd,BigInt.asUintN(64,-2n),box.readInt32LE(0)+16,box.readInt32LE(4)+16,0,0,0x211);
        position(hwnd,target.hwnd,0,0,0,0,0x213);
        const covered=logic.codexCoversPet(hwnd);await wait(1400);
        real={covered,restored:!logic.codexCoversPet(hwnd)&&!!(style(hwnd,-20)&8)};
      }
      const original=logic.codexCoversPet,peer=new e.BrowserWindow({...pet.getBounds(),show:false,focusable:false,skipTaskbar:true,alwaysOnTop:true});
      try {
        const other=peer.getNativeWindowHandle().readBigUInt64LE(0);
        logic.codexCoversPet=handle=>original(handle,(_api,candidate)=>BigInt(candidate)===other);
        peer.showInactive();position(other,BigInt.asUintN(64,-1n),0,0,0,0,0x213);
        const bothPinned=!!(style(hwnd,-20)&8)&&!!(style(other,-20)&8),covered=logic.codexCoversPet(hwnd);
        await wait(1500);
        return {real,bothPinned,covered,restored:!logic.codexCoversPet(hwnd)};
      }finally{logic.codexCoversPet=original;peer.destroy();}
    })()`);
    console.log(JSON.stringify({ordering}));
    if(ordering.real) assert.deepEqual(ordering.real,{covered:true,restored:true});
    assert.ok(ordering.bothPinned && ordering.covered && ordering.restored);
    await inRenderer('codexMonitor.setPetSettings({alwaysOnTop:false})');
    await delay(150);
    assert.equal(await topmostProbe(false),false);
    await shutdown(); child = launch(); await connect();
    let cold;
    for(let i=0;i<100;i++){cold=await evaluate(infoExpression).catch(error=>{if(error.message.includes("Promise was collected"))return null;throw error;});if(cold)break;await delay(100);}
    assert.equal(path.resolve(cold.profile),path.resolve(profile));owned=true;assert.notEqual(cold.pid,native.pid);
    assert.deepEqual(readManualUsage(path.join(profile,'manual-usage.json')),manualBefore);
    await shutdown();
    const result={version:pkg.version,rootPid:native.pid,coldPid:cold.pid,executable:native.executable,realLedgerBytes:sourceBytes.length,manualEntries:manualBefore.entries.length,
      archiveRecovery:true,coldRestart:true,manualPreserved:true,packagedAsarMatch:true,presentation,trend,petSqueeze,speedVisual,ordering};
    fs.writeFileSync(path.join(output,`smoke-${pkg.version}-audit.json`),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));
  }catch(error){console.error(error.stack);process.exitCode=1;if(socket&&owned)await shutdown().catch(()=>{});}
  finally{socket?.close();child?.unref();}
})();
