import {test} from "node:test";
import assert from "node:assert/strict";
import {levelDb, detectPitch, targets, pitchReading, historyPoint, microphoneHub, recordMicrophone, recordingExtension} from "./static/tuner.js";

const sine = (amplitude, frequency = 442, rate = 48000, length = 2048) =>
  Float32Array.from({length}, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate));

test("relative RMS level responds to amplitude and silence", () => {
  assert.equal(levelDb(new Float32Array(2048)), -Infinity);
  assert.ok(Math.abs(levelDb(sine(0.5)) - levelDb(sine(0.25)) - 20*Math.log10(2)) < 0.001);
  assert.ok(Math.abs(levelDb(sine(1)) + 3.01) < 0.1);
});

test("pitch offset preserves direction, reference and invalid-note gaps", () => {
  const options = targets("chromatic");
  for (const cents of [-20, 0, 20]) {
    const hz = 442 * 2**(cents/1200);
    const measured = detectPitch(sine(0.5,hz),48000,new Float64Array(300));
    const reading = pitchReading(measured,options,"69","chromatic");
    assert.ok(Math.abs(reading.cents-cents)<1);
    assert.equal(reading.label,"A4");
    assert.equal(historyPoint({time:10,db:-20},reading).midi,69);
  }
  assert.equal(pitchReading(null,options,"","chromatic"),null);
  assert.deepEqual(historyPoint({time:12,db:-Infinity},null),{time:12,db:-70,cents:null,midi:null});
  const off = pitchReading(442 * 2**(300/1200),targets("strings"),"","strings");
  assert.equal(off.outside,true);
  assert.equal(historyPoint({time:14,db:-20},off).cents,null);
});

test("two microphone clients share capture, and last client releases it", async () => {
  let requests=0, stops=0, closes=0, disconnected=0;
  const track={stop(){stops++},addEventListener(){}};
  const stream={getTracks:()=>[track],getAudioTracks:()=>[track]};
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis,"navigator");
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{mediaDevices:{async getUserMedia(){requests++; return stream}}}});
  globalThis.AudioContext=class {
    sampleRate=48000;
    async resume(){}
    async close(){closes++}
    createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(buffer){buffer.set(sine(0.4))}}}
    createMediaStreamSource(){return {connect(){},disconnect(){disconnected++}}}
  };
  try {
    const hub=microphoneHub(), frames1=[], frames2=[];
    const a=hub.client(f=>frames1.push(f),()=>{}), b=hub.client(f=>frames2.push(f),()=>{});
    await a.start(); await b.start();
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal(requests,1);
    assert.ok(frames1.length>=3 && frames2.length>=3);
    assert.equal(frames1.at(-1),frames2.at(-1));
    assert.ok(Math.abs(frames2.at(-1).pitch-442)<1);
    a.stop(); assert.equal(stops,0); assert.equal(b.active,true);
    b.stop(); assert.equal(stops,1); assert.equal(closes,1); assert.equal(disconnected,1);
  } finally {
    delete globalThis.AudioContext;
    Object.defineProperty(globalThis,"navigator",oldNavigator);
  }
});

test("explicit input selection is shared and never silently falls back", async () => {
  const requests=[], states=[];
  let ended, stopped=0, unavailable=false;
  const track={label:"AirPods",stop(){stopped++},addEventListener(type,cb){if(type==="ended")ended=cb}};
  const stream={getTracks:()=>[track],getAudioTracks:()=>[track]};
  const oldNavigator=Object.getOwnPropertyDescriptor(globalThis,"navigator");
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{mediaDevices:{
    async enumerateDevices(){return [{kind:"audioinput",deviceId:"pods",label:"AirPods"},{kind:"audiooutput",deviceId:"speaker"}]},
    async getUserMedia(options){requests.push(options);if(unavailable)throw Object.assign(new Error(),{name:"OverconstrainedError"});return stream;}
  }}});
  globalThis.AudioContext=class {
    sampleRate=48000; async resume(){} async close(){}
    createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(){}}}
    createMediaStreamSource(){return {connect(){},disconnect(){}}}
  };
  const hub=microphoneHub();
  const a=hub.client(()=>{},(state,message)=>states.push([state,message]));
  const b=hub.client(()=>{},()=>{});
  try {
    assert.equal((await hub.devices()).length,1);
    assert.equal(hub.selectDevice("pods"),true);
    await a.start(); await b.start();
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].audio.deviceId,{exact:"pods"});
    assert.equal(requests[0].audio.echoCancellation,false);
    assert.equal(requests[0].audio.noiseSuppression,false);
    assert.equal(requests[0].audio.autoGainControl,false);
    assert.equal(a.stream,stream);assert.equal(b.stream,stream);
    assert.equal(hub.source().label,"AirPods");
    assert.equal(hub.selectDevice("internal"),false);
    ended();
    assert.equal(a.active,false);assert.equal(b.active,false);assert.equal(a.stream,null);
    assert.equal(hub.source().busy,false);assert.equal(stopped,1);
    unavailable=true;
    await a.start();
    assert.equal(requests.length,2);assert.deepEqual(requests[1].audio.deviceId,{exact:"pods"});
    assert.match(states.at(-1)[1],/所选麦克风不可用/);assert.equal(hub.source().deviceId,"pods");
    assert.equal(hub.selectDevice(""),true);
    unavailable=false;await a.start();
    assert.equal(requests[2].audio.deviceId,undefined);
  } finally {
    a.stop();b.stop();delete globalThis.AudioContext;
    Object.defineProperty(globalThis,"navigator",oldNavigator);
  }
});


test("recording uses the analysis stream and produces an accurately named audio blob", async () => {
  const stream={}, callbacks={}, completed=[], errors=[];
  let instance;
  class Recorder {
    static isTypeSupported(type){return type === "audio/webm;codecs=opus"}
    constructor(input,options){assert.equal(input,stream);this.mimeType=options.mimeType;this.state="inactive";instance=this;}
    addEventListener(type,callback){callbacks[type]=callback;}
    start(timeslice){assert.equal(timeslice,1000);this.state="recording";}
    stop(){this.state="inactive";callbacks.dataavailable({data:new Blob(["last"],{type:this.mimeType})});callbacks.stop();}
  }
  const recording=recordMicrophone(stream,{onComplete:blob=>completed.push(blob),onError:msg=>errors.push(msg)},Recorder);
  callbacks.dataavailable({data:new Blob(["first"],{type:instance.mimeType})});
  recording.stop(); recording.stop();
  assert.equal(completed.length,1);assert.equal(await completed[0].text(),"firstlast");
  assert.equal(completed[0].type,"audio/webm;codecs=opus");
  assert.equal(recordingExtension(completed[0].type),"webm");
  assert.equal(recordingExtension("audio/mp4"),"m4a");
  assert.equal(errors.length,0);
});
