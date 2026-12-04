# 🌫️ Hookah Baar – The Online Hookah Lounge

A fun browser project that uses your **webcam**, **hand tracking** and **face tracking**
to play with a virtual hookah. Pick up the pipe with your hand, bring it to your mouth,
breathe in, then blow out virtual smoke.

> This is only a visual toy. No real smoking is involved.

## ✨ Features

- Real-time hand tracking (grab the pipe with your hand)
- Face tracking (detects your mouth and when it is open)
- 3 steps: pick up → inhale → blow
- Animated smoke, glowing coal and bubbling water jar
- Bubble sounds, round counter, 3 flavour colours
- No install needed: plain HTML, CSS and JavaScript

## 🧠 How it works

1. The webcam video is shown full screen.
2. [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) finds your hand and face in every frame.
3. A canvas draws the hookah on top of the video.
4. A small state machine controls the steps:
   `pick → mouth → inhale → blow → done`

## 🚀 Run it locally

The camera only works on `localhost` or `https`, so do **not** double-click the file.

**Option 1 – VS Code (easiest)**
1. Install the **Live Server** extension.
2. Right-click `index.html` → **Open with Live Server**.
3. Click **Start camera** and allow camera access.

**Option 2 – Python**
```bash
python -m http.server 8000
```
Then open http://localhost:8000

You need internet the first time, because the tracking models are downloaded from the web.

## 🛠️ Tech used

HTML5 Canvas · JavaScript (ES modules) · MediaPipe Hand Landmarker · MediaPipe Face Landmarker · Web Audio API

## 📁 Project structure

```
hookah-baar/
├── index.html   # page structure
├── style.css    # looks
├── script.js    # tracking, game logic, drawing
└── README.md
```

## 🔧 Troubleshooting

| Problem | Fix |
|---|---|
| Camera blocked | Click the camera icon in the address bar → Allow → reload |
| "Camera in use" | Close Zoom, Meet, OBS or other tabs using the camera |
| Pipe is hard to grab | Raise `grabDistance` in `CONFIG` inside `script.js` |
| Blowing isn't detected | Lower `jawOpenThreshold` in `CONFIG` |

## 🔮 Ideas to improve

- Two-player mode
- Score and timer
- Different hookah designs
- Smoke sound effects

## 👤 Author

Made by **Asad Ullah Rasheed** – [GitHub](https://github.com/asadullah-dev1)