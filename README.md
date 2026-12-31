# akash-portfolio

My portfolio: **[akashscherian.github.io/akash-portfolio](https://akashscherian.github.io/akash-portfolio/)**

![The top of the site: my name, drawn by a small neural network](preview.png)

A black and white site where you can try my projects instead of reading about them. I built it with AI coding tools.

## What runs in your browser

- **The name at the top** is drawn by a small neural network that trains while you watch. You can teach it another word.
- **[PharmAudit](https://akashscherian.github.io/akash-portfolio/#pharmaudit):** break a record and see which of 14 data rules catches it.
- **[AgriBot 2.0](https://akashscherian.github.io/akash-portfolio/#agribot):** drive the robot through a field, photograph leaves and water the dry plants.
- **[Network Packet Analyzer](https://akashscherian.github.io/akash-portfolio/#packets):** start a port scan on simulated traffic and wait for the warning.
- **[Secret sharing](https://akashscherian.github.io/akash-portfolio/#secret):** see why three people can rebuild a secret and two can't.
- **[Ask about me](https://akashscherian.github.io/akash-portfolio/#ask):** a small search engine (BM25) over facts about me. It isn't a chatbot.

## Run it

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000`. The tests need Node.js 20 or newer:

```bash
npm test
```

## How it's built

Plain HTML, CSS and JavaScript, with no framework, no build step and no third-party requests.

- `js/logic/` holds the logic of each demo without any page code, so Node can test it.
- `js/demos/` draws the demos. Each one pauses when it's off screen.
- `js/main.js` loads the demos and handles the colours, the "Find five mistakes" game and the clock.

It works with a keyboard and respects the reduced motion setting.

## Credits

Fonts: [Archivo](https://github.com/Omnibus-Type/Archivo) and Reenie Beanie, both under the SIL Open Font License (see `fonts/`). Map shape: Natural Earth.
