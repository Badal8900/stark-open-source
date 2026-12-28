# Stark

A personal AI assistant that lives on your Windows PC. He listens, talks, works the PC
for you, learns, and takes orders only from his owner.

## Start

1. Install once, in this folder:

   ```
   uv sync --extra desktop --extra voice --extra ultron-desktop --extra browser
   cd frontend
   npx -y npm@11.19.0 install
   ```

2. Double-click `Start Stark.cmd`.
3. Say "Stark" (or "Ultron", his backup name), or type in his window.

## What he does

- **Only his owner.** Once he has learned your voice he locks himself to you. Requests
  without your voice or your window's key are refused.
- **His own brain.** A small model runs inside the PC through [Ollama](https://ollama.com)
  and works without internet. Say "go private" to use only that one. For harder work he
  can use a bigger cloud model of your choice.
- **Works the PC.** Apps, windows, files, commands, screen, browser, media, reminders,
  calendar and mail.
- **Automations.** "Every weekday at 9, open Chrome and tell me the weather."
- **Learns.** From talks with you, from the web, and by asking other AI models.
- **Knows right from wrong.** Changes to the PC wait for your yes. Wiping disks, switching
  protection off, taking passwords and harming people are refused in code.

## Private files

Keys, memory, the voiceprint and the owner key are kept in `~/.openjarvis`, never in this
repository. Never commit them.

## Copyright and licence

Copyright 2026 [Badal](https://github.com/Badal8900), for Stark's own changes and additions.
The parts taken from earlier projects stay the copyright of their authors, listed below.
Everything is under the [Apache License 2.0](LICENSE).

## Credits

Stark is a modified version of [Open Ultron](https://github.com/codeWithNitish01/OpenUltron),
which is based on [OpenJarvis](https://github.com/open-jarvis/OpenJarvis). Both are used
under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE). The code package and some
settings still use the name `ultron`. Ultron's own guide is in
[docs/ORIGINAL-README.md](docs/ORIGINAL-README.md).
