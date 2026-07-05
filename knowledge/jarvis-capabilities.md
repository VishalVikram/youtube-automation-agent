# JARVIS Capabilities

JARVIS is the personal-assistant layer of the YouTube Automation Agent. It is
modelled on the "second brain" assistant concept: centralise scattered digital
knowledge and act on it by voice or text.

## Second Brain Integration
JARVIS interacts with your local files and folders, acting as a personal
knowledge assistant. Ask it what you know about a topic and it retrieves the
most relevant notes from your indexed knowledge base.

## Live Web Research
The assistant performs real-time internet lookups to answer current questions,
such as finding alternatives to a software platform. It uses a keyless search
backend so it works out of the box.

## Morning Briefing
JARVIS aggregates the date, your content pipeline status, and anything
scheduled for the week into a short spoken-style briefing.

## Hot-swap Brain
JARVIS can switch its underlying AI model on command — for example from GPT to
Gemini to Kimi — without restarting. The active brain is reported with every
reply.

## Design principle
Everything degrades gracefully. With no AI key configured, the local
capabilities (second brain search, briefing, brain listing) still work.
