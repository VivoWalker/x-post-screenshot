"""Shared real MediaRecorder path with synthetic tab audio and video."""
import base64
import json
import shutil
import subprocess


def check_recording(test, page):
    output = page.evaluate("""async () => {
      const c=document.createElement('canvas'); c.width=320;c.height=240;
      const ctx=c.getContext('2d');
      function paint() {
        ctx.fillStyle='green';ctx.fillRect(0,0,320,240);
        ctx.fillStyle='#ff00ff';ctx.fillRect(8,8,24,24);
        ctx.fillStyle='#00ffff';ctx.fillRect(288,208,24,24);
      }
      paint(); const timer=setInterval(paint,40);
      const audio=new AudioContext(), dest=audio.createMediaStreamDestination(), osc=audio.createOscillator();
      osc.connect(dest);osc.start(); await audio.resume();
      const stream=new MediaStream([...c.captureStream(24).getTracks(),...dest.stream.getAudioTracks()]);
      let denied=true;
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
        if (denied) throw new DOMException('fixture denial','NotAllowedError');
        return stream;
      }});
      const send=(type,fields={})=>handleMessage({type,jobId:'j',...fields});
      try {
        const capture={width:320,height:240,top:0,left:0};
        const rect={left:40,top:50,width:100,height:90};
        const prepare=async()=>{
          await send('X_SHOT_BEGIN',{capture});
          await send('X_SHOT_FRAME',{dataUrl:c.toDataURL(),frame:{scrollY:0,contentTop:0,contentBottom:240,viewportWidth:320,viewportHeight:240}});
          await send('X_SHOT_FINISH',{forVideo:true});
          await send('X_SHOT_RECORD_BEGIN',{capture,layout:{documentVideoRect:rect,preservePostLayout:true}});
        };
        try {
          await prepare();
          throw Error('unexpected recording after denial');
        } catch (e) {
          if (e.name !== 'NotAllowedError') throw e;
        }
        dispose();
        denied=false;
        await prepare();
        await send('X_SHOT_RECORD_CALIBRATE',{markers:{first:{x:20,y:20},second:{x:300,y:220}}});
        await send('X_SHOT_RECORD_START',{videoRect:rect});
        await new Promise(r=>setTimeout(r,1000));
        const result=await send('X_SHOT_RECORD_FINISH');
        if(stream.getTracks().some(t=>t.readyState!=='ended')) throw Error('live track after finish');
        return result.dataUrl;
      } finally { clearInterval(timer); dispose();osc.stop(); await audio.close(); }
    }""")
    data = base64.b64decode(output.split(",", 1)[1])
    test.assertIn(b"ftyp", data[:32])
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        test.skipTest("Recording produced MP4. ffprobe is required for stream and sync assertions.")
    probe = subprocess.run([ffprobe, "-v", "error", "-show_streams", "-show_packets", "-of", "json", "pipe:0"],
        input=data, capture_output=True, check=True)
    media = json.loads(probe.stdout)
    streams = media["streams"]
    packets = media["packets"]
    times = [[float(p["pts_time"]) for p in packets if p["codec_type"] == kind] for kind in ("audio", "video")]
    starts, ends = list(map(min, times)), list(map(max, times))
    test.assertLess(abs(starts[0] - starts[1]), 0.25, starts)
    for start, end in zip(starts, ends):
        test.assertGreater(end - start, 0.5)
    test.assertLess(abs(ends[0] - ends[1]), 0.25, ends)
    test.assertEqual({s["codec_type"] for s in streams}, {"audio", "video"})
    video = next(s for s in streams if s["codec_type"] == "video")
    test.assertEqual((video["width"], video["height"]), (160, 120))
