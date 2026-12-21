const test = require("node:test");
const assert = require("node:assert/strict");

// Four authored 100 ms word windows, independent of Kokoro or the reader's
// lookup function. Use a different page clock to catch clock-domain mistakes.
function capture(steps, {rate = 1, lagMs = 0, finish = true} = {}) {
  const words = [[0,0,80], [1,100,180], [2,200,280], [3,300,380]];
  const events = [];
  let active = -1;
  const emit = (event, time, fields) => events.push({seq: events.length, run: 1, audio: 0, chunk: 0,
    atMs: 1000 + time / rate, mediaMs: time, rate, event, ...fields});
  emit("run", 0, {audio: null, chunk: null, mediaMs: null, fromWord: 0, lagSettingMs: lagMs, word: -1});
  emit("timeline", 0, {startWord: 0, endWord: 4, fromWord: 0, durationMs: 400, device: "wasm",
    words, generated: words.map(w => w.slice(1)), labelMismatches: []});
  function commit(time, word, fields = {}) {
    emit("word", time, {previous: active, word, requested: word, activeCount: word < 0 ? 0 : 1,
      sentence: word < 0 ? -1 : 0, cause: "clock", ...fields});
    active = word;
  }
  commit(0, 0, {cause: "chunkStart"});
  emit("media", 0, {action: "playing"});
  for (const [time, word] of steps) commit(time, word);
  if (finish) {
    emit("media", 400, {action: "ended"});
    emit("end", 400, {status: "finished"});
  } else {
    emit("snapshot", 350, {});
  }
  return {version: 3, surface: "paste", rate, lagMs, requestedDevice: "cpu", status: finish ? "finished" : "recording",
    completed: finish, eventCount: events.length, sha256: "source", events,
    document: {words: 4, sentences: 1, ranges: [[0,3,0],[4,7,0],[8,13,0],[14,18,0]]}};
}

test("direct events reconstruct each known half-open interval including the first and last words", async () => {
  const {analyzeTimeline, wordTimelineCsv} = await import("../../scripts/highlight-timeline.mjs");
  const r = analyzeTimeline(capture([[100,1],[200,2],[300,3]]));
  assert.equal(r.passed, true);
  assert.equal(r.summary.scheduleAgreementPct, 100);
  assert.deepEqual(r.clips[0].intervals.map(s => [s.word,s.startMs,s.endMs]), [[0,0,100],[1,100,200],[2,200,300],[3,300,400]]);
  assert.deepEqual(r.clips[0].words.map(w => w.dwellMs), [100,100,100,100]);
  assert.equal(r.summary.p95AbsoluteOnsetErrorMs, 0);
  assert.match(wordTimelineCsv(r, [{text: 'a"b'}]), /"a""b"/);
});

test("one millisecond A–B–A and changes at identical media time survive replay", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const r = analyzeTimeline(capture([[100,1],[140,2],[141,1],[200,2],[250,3],[250,2],[300,3]]));
  assert.equal(r.passed, false);
  assert.equal(r.summary.backwards, 2);
  assert.ok(r.summary.bounces >= 2);
  assert.deepEqual(r.clips[0].words[1].actual.map(s => [s.startMs,s.endMs]), [[100,140],[141,200]]);
  assert.equal(r.clips[0].words[1].dwellMs, 99);
  assert.equal(r.transitions.filter(e => e.mediaMs === 250).length, 2);
});

test("the reader's downloadable journal preserves same-tick DOM writes and the actual word", async t => {
  const {parseHTML} = require("linkedom");
  const {PasteHighlightRecording} = await import("../../extension/highlight-trace.mjs");
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  t.mock.method(console, "debug", () => {});
  const names = ["one","two","three","four"];
  const {document} = parseHTML('<article><span data-sentence-index="0" class="is-current-sentence">'
    + names.map((s,i) => `<b class="local-tts-word" data-word-index="${i}">${s}</b>`).join(" ") + "</span></article>");
  const reader = document.querySelector("article"), nodes = reader.querySelectorAll("b");
  const fixture = capture([]);
  const journal = new PasteHighlightRecording(names.join(" "), fixture.document,
    {requestedDevice:"cpu", rate:1, lagMs:0}, names);
  const audio = Object.assign(new EventTarget(), {currentTime:0, playbackRate:1, src:"data:audio/wav;base64,AA=="});
  journal.beginRun(1,0,0);
  journal.attach(audio,0);
  const {startWord,endWord,fromWord,durationMs,device,words,generated} = fixture.events[1];
  journal.record("timeline",{startWord,endWord,fromWord,durationMs,device,words,generated});
  function activate(index, ms, requested = index) {
    audio.currentTime = ms / 1000;
    reader.querySelector(".is-current")?.classList.remove("is-current");
    nodes[index].classList.add("is-current");
    journal.applied(reader, "clock", requested, requested);
  }
  activate(0,0);
  audio.dispatchEvent(new Event("playing"));
  activate(1,100);
  activate(2,140,3);
  activate(1,140);
  activate(2,200);
  activate(3,300);
  audio.currentTime = 0.4;
  audio.dispatchEvent(new Event("ended"));
  journal.end("finished");
  const raw = await journal.snapshot();
  assert.equal(raw.document.displayedWords,undefined);
  assert.deepEqual((await journal.snapshot(true)).document.displayedWords,names);
  const report = analyzeTimeline(raw);
  assert.deepEqual(report.transitions.filter(e => e.mediaMs === 140).map(e => e.to),[2,1]);
  assert.equal(report.summary.backwards,1);
  assert.ok(report.issues.some(i => i.kind === "wrongAppliedWord" && i.to === 2 && i.requested === 3));
});

test("skips, blank time, wrong attachment, wrong sentence and no overlap fail independently", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const t = capture([[50,1],[80,-1],[200,2],[300,3]]);
  const e = t.events.find(e => e.word === 2);
  e.sentence = 1;
  e.activeCount = 2;
  const r = analyzeTimeline(t);
  assert.equal(r.passed, false);
  for (const kind of ["wrongSentence","wrongAppliedWord","blankWhilePlaying","missedWordWindow"])
    assert.ok(r.issues.some(i => i.kind === kind), kind);
  const skipped = analyzeTimeline(capture([[200,2],[300,3]]));
  assert.deepEqual(skipped.neverActive, [1]);
  assert.equal(skipped.summary.skips, 1);
});

test("a user's seek starts a separate traversal and a live export is partial", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const t = capture([[100,1],[200,2],[300,3]], {finish: false});
  const events = t.events;
  events.pop();
  const extra = (event, fields) => events.push({seq: events.length, atMs: 1350, run: 2,
    chunk: null, audio: null, mediaMs: null, rate: 1, event, ...fields});
  extra("media", {run:1, chunk:0, audio:0, mediaMs:350, action:"detach"});
  extra("run", {fromWord: 1, word:3, lagSettingMs:0});
  extra("word", {previous:3, word:1, requested:1, sentence:0, activeCount:1, cause:"seek"});
  extra("snapshot", {});
  t.eventCount = events.length;
  const r = analyzeTimeline(t);
  assert.equal(r.summary.backwards, 0);
  assert.equal(r.summary.status, "partial");
  assert.equal(r.clips[0].words[3].dwellMs, 50);
});

test("two seconds paused contributes zero playing dwell and 1.5x delay uses media milliseconds", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const t = capture([[130,1],[230,2],[330,3]], {rate:1.5, lagMs:20});
  const insert = t.events.findIndex(e => e.word === 2);
  for (const e of t.events.slice(insert)) e.atMs += 2000;
  t.events.splice(insert, 0, ...["pause","playing"].map((action, i) => ({event:"media", action, audio:0, chunk:0, run:1,
    mediaMs:180, rate:1.5, atMs:1120 + i*2000})));
  t.events.forEach((e,i) => {e.seq=i});
  t.eventCount = t.events.length;
  const r = analyzeTimeline(t);
  assert.equal(r.passed,true);
  assert.equal(r.clips[0].words[1].visits,1);
  assert.equal(r.clips[0].words[1].actual.length,2);
  assert.equal(r.clips[0].words[1].dwellMs,66.667);
  assert.equal(r.summary.scheduleAgreementPct,100);
});

test("negative highlight offset schedules earlier transitions and aligns withConfiguredLag", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const {overlapWithWord} = await import("../../scripts/score-listening-labels.mjs");
  const t = capture([[70,1],[170,2],[270,3]], {rate:1, lagMs:-30});
  const r = analyzeTimeline(t);
  assert.equal(r.passed, true);
  assert.equal(r.summary.scheduleAgreementPct, 100);
  const adjusted = overlapWithWord(r.clips[0].intervals, 1, 110, 190, true);
  assert.equal(adjusted.status, "aligned");
  assert.equal(adjusted.targetMs, 80);
});

test("a late plan followed perfectly still disagrees with independently labeled speech", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const {overlapWithWord} = await import("../../scripts/score-listening-labels.mjs");
  const t = capture([[160,1],[200,2],[300,3]]);
  t.events[1].words[1][1] = 160;
  t.events[1].generated[1][0] = 160;
  const r = analyzeTimeline(t);
  assert.equal(r.summary.scheduleAgreementPct,100);
  const heard = overlapWithWord(r.clips[0].intervals, 1, 110, 150, false);
  assert.equal(heard.status,"noOverlap");
  assert.deepEqual(heard.assignments, [{word:0,startMs:110,endMs:150,lagMs:0}]);
});

test("missing journal events and an unlogged DOM change cannot pass", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const t = capture([[100,1],[200,2],[300,3]]);
  t.events[4].seq++;
  const witness = {sha256:t.sha256, rate:t.rate, lagMs:t.lagMs, requestedDevice:"cpu",
    document:{words:4, indexes:[0,1,2,3],sentenceByWord:[0,0,0,0]}, operations:[[0,true],[0,false],[1,true],[1,false],[3,true]]};
  const r = analyzeTimeline(t, witness);
  assert.equal(r.passed, false);
  assert.ok(r.issues.some(i=>i.kind==="eventOrder"));
  assert.ok(r.issues.some(i=>i.kind==="unrecordedDomMutation"));
});

test("corrupt source ranges or word plans produce a failed report", async () => {
  const {analyzeTimeline, wordTimelineCsv} = await import("../../scripts/highlight-timeline.mjs");
  const trace = capture([[100,1],[200,2],[300,3]]);
  trace.document.displayedWords = ["one", "two", "three", "four"];
  assert.match(wordTimelineCsv(analyzeTimeline(trace)), /"three"/);
  trace.document.ranges.pop();
  const source = analyzeTimeline(trace);
  assert.ok(source.issues.some(i => i.kind === "invalidSourceRanges"));
  trace.events[1].words[0] = null;
  const plan = analyzeTimeline(trace);
  assert.ok(plan.issues.some(i => i.kind === "invalidMappedWord"));
  assert.equal(plan.passed, false);
});

test("reviewed labels bind to the exact source and recording and return overlap in milliseconds", async t => {
  const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
  const {createHash} = require("node:crypto");
  const {scoreListeningLabels} = await import("../../scripts/score-listening-labels.mjs");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"highlight-labels-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  await fs.mkdir(path.join(dir,"audio"));
  const trace = capture([[130,1],[230,2],[330,3]],{lagMs:30});
  const put = (name,value) => fs.writeFile(path.join(dir,name),JSON.stringify(value));
  await fs.writeFile(path.join(dir,"audio/0.wav"),"actual WAV");
  const digest = createHash("sha256").update("actual WAV").digest("hex");
  trace.audioSha256 = [digest];
  await put("trace.json",trace);
  await put("benchmark.json",{sha256:trace.sha256,rate:1,lagMs:30,requestedDevice:"cpu",
    document:{words:4,wordsSha256:createHash("sha256").update(JSON.stringify(["one","two","three","four"])).digest("hex"),
      indexes:[0,1,2,3],sentenceByWord:[0,0,0,0],expected:{wordCount:4}},
    operations:[[0,true],[0,false],[1,true],[1,false],[2,true],[2,false],[3,true]]});
  await put("reference.json",{sentences:["one two three four"]});
  const label = {word:1,text:"two",chunk:0,wavSha256:digest,startMs:100,endMs:125};
  const score = row => scoreListeningLabels(dir,{sourceSha256:"source",intervals:[row]});
  const r = await score(label);
  assert.equal(r.words[0].asHeard.wrongMs,25);
  assert.equal(r.words[0].withConfiguredLag.targetMs,25);
  const absent = await scoreListeningLabels(dir,{model:"independent",sourceSha256:"source",intervals:[],consensus:[]});
  assert.equal(absent.summary.status,"unscored");
  await assert.rejects(score({...label,wavSha256:"unrelated"}), /digest|differs/);
  await assert.rejects(score({...label,text:"four"}), /reference word/);
  await put("reference.json",{sentences:["one two dropped four"]});
  await assert.rejects(score(label), /source transcription/);
  await put("reference.json",{sentences:["one two three four"]});
  trace.events[4].seq++;
  await put("trace.json",trace);
  await assert.rejects(score(label), /eventOrder/);
});

test("a DOM activation can pass the journal and miss every visible frame during speech", async () => {
  const {analyzeTimeline} = await import("../../scripts/highlight-timeline.mjs");
  const trace = capture([[100,1],[200,2],[300,3]]);
  trace.audioSha256 = ["known-wav"];
  assert.equal(analyzeTimeline(trace).passed, true);
  const reference = {sentences: ["one two three four"], opening: {sentenceCount: 1, maxFrameGapMs: 100, recordings: [
    {chunk: 0, wavSha256: ["known-wav"], words: [{index: 1, text: "two", startMs: 120, endMs: 160}]}
  ]}};
  const frames = [0,1,2,3].map(word => ({word, audio: 0, mediaMs: word * 100 + 30, atMs: word * 100 + 30, visible: true}));
  const witness = {sha256: trace.sha256, rate: 1, lagMs: 0, requestedDevice: "cpu",
    document: {words: 4, expected: {wordCount: 4}}, openingReference: reference, openingFrames: {frames, ended: [0]},
    operations: [[0,true],[0,false],[1,true],[1,false],[2,true],[2,false],[3,true]]};
  const replay = () => analyzeTimeline(trace, witness);
  assert.equal(replay().passed, true);
  frames[2].atMs += 150;
  assert.equal(replay().opening.targets[0].status, "incompleteFrameWindow");
  frames[2].atMs -= 150;
  frames.splice(2, 0, {word: 2, audio: 0, mediaMs: 150, atMs: 150, visible: true});
  assert.equal(replay().opening.targets[0].status, "mixedHighlightsDuringSpeech");
  frames.splice(2, 1);
  frames.splice(2, 0, {word: 0, audio: 0, mediaMs: 160, atMs: 160, visible: true});
  assert.ok(replay().issues.some(i => i.kind === "visibleBounce"));
  frames.splice(2, 1);
  frames[1].visible = false;
  assert.equal(replay().passed, false);
  assert.deepEqual(replay().issues.map(i => i.kind), ["noVisibleFrame", "wrongHighlightDuringSpeech"]);
  frames[1].visible = true;
  frames[1].mediaMs = 180;
  assert.equal(replay().opening.wordsWithVisibleFrames, 4);
  assert.equal(replay().opening.targets[0].status, "noFrameDuringSpeech");
  trace.audioSha256 = ["changed-wav"];
  assert.equal(replay().opening.targets[0].status, "unknownRecording");
});
