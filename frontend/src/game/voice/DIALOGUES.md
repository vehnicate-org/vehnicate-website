# Dialogue recordings

Every line a person speaks in the driving game. Record **one file per sentence** and drop it in this folder (`frontend/src/game/voice/`) with the file name shown. The game then plays your recording instead of the computer voice. Any sentence without a file keeps the computer voice, so you can add them a few at a time.

- **Format:** `.mp3` is best (`.m4a`, `.ogg`, `.wav` and `.webm` also work). Mono, about 2-4 seconds each, little silence before and after.
- **Man or woman:** the people who stop you on the road can be either. Add `.m` or `.f` before the extension for a man's or a woman's take, e.g. `thanks-boss.m.mp3` and `thanks-boss.f.mp3`. A file with neither (`thanks-boss.mp3`) is used for anyone. Where a sentence is said by a man or a woman only, that is noted.
- **Shared sentences:** a few sentences appear in more than one place (e.g. "Anna, excuse me."); one file covers all of them. They are listed once.
- **Not recordable:** "That's ___ Gold coins." has the bill amount in it, so it stays with the computer voice.
- The guide at the edge of the map already uses your earlier recording (`public/audio/vehnicate-guide.mp3`).

Files in this folder are bundled into the site when it is built, so they go live when you deploy.

## Stopped behind your car (someone walks up to your window)
_Speaker: either: a man (`.m`) and/or a woman (`.f`)_

| # | Sentence | File name |
|---|---|---|
| 1 | Anna, excuse me. | `anna-excuse-me.mp3` |
| 2 | Can you move your vehicle a little? | `can-you-move-your-vehicle-a-little.mp3` |
| 3 | We've been stuck behind you for some time. | `weve-been-stuck-behind-you-for-some-time.mp3` |
| 4 | Sir, one minute. | `sir-one-minute.mp3` |
| 5 | You're blocking the whole road, no? | `youre-blocking-the-whole-road-no.mp3` |
| 6 | Please, just move to the side. | `please-just-move-to-the-side.mp3` |
| 7 | Hello, boss! | `hello-boss.mp3` |
| 8 | What happened, breakdown aa? | `what-happened-breakdown-aa.mp3` |
| 9 | If not, please move. Everyone is waiting. | `if-not-please-move-everyone-is-waiting.mp3` |
| 10 | Excuse me, sir. | `excuse-me-sir.mp3` |
| 11 | I have to reach somewhere urgently. | `i-have-to-reach-somewhere-urgently.mp3` |
| 12 | Could you move a bit to the left, please? | `could-you-move-a-bit-to-the-left-please.mp3` |
| 13 | Anna, please. | `anna-please.mp3` |
| 14 | I'm getting late for work. | `im-getting-late-for-work.mp3` |
| 15 | Just take your vehicle to the side. | `just-take-your-vehicle-to-the-side.mp3` |

## ...and if you still don't move
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| 16 | Sir, please yaar. | `sir-please-yaar.mp3` |
| 17 | I'm asking you nicely. | `im-asking-you-nicely.mp3` |
| 18 | Just move your vehicle. | `just-move-your-vehicle.mp3` |
| 19 | Anna, seriously? | `anna-seriously.mp3` |
| 20 | The whole line is honking at us. | `the-whole-line-is-honking-at-us.mp3` |
| 21 | Move it, please! | `move-it-please.mp3` |
| 22 | Boss, what is this? | `boss-what-is-this.mp3` |
| 23 | Five minutes I'm waiting. | `five-minutes-im-waiting.mp3` |
| 24 | Please move, no! | `please-move-no.mp3` |

## You're standing in the middle of the road, on foot
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| – | Anna, excuse me. | `anna-excuse-me.mp3` _(listed above)_ |
| 25 | Can you step to the side? | `can-you-step-to-the-side.mp3` |
| 26 | You're standing right in the middle of the road. | `youre-standing-right-in-the-middle-of-the-road.mp3` |
| – | Sir, one minute. | `sir-one-minute.mp3` _(listed above)_ |
| 27 | Please move to the footpath, no? | `please-move-to-the-footpath-no.mp3` |
| 28 | Vehicles can not go. | `vehicles-can-not-go.mp3` |
| – | Hello, boss! | `hello-boss.mp3` _(listed above)_ |
| 29 | Why are you standing in the road? | `why-are-you-standing-in-the-road.mp3` |
| 30 | Please move aside, everyone is waiting. | `please-move-aside-everyone-is-waiting.mp3` |

## ...and if you still don't move
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| – | Sir, please yaar. | `sir-please-yaar.mp3` _(listed above)_ |
| 31 | Just move to the side. | `just-move-to-the-side.mp3` |
| 32 | You will get hit standing there. | `you-will-get-hit-standing-there.mp3` |
| – | Anna, seriously? | `anna-seriously.mp3` _(listed above)_ |
| 33 | The whole line is honking. | `the-whole-line-is-honking.mp3` |
| 34 | Please get off the road! | `please-get-off-the-road.mp3` |

## When you move out of the way
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| 35 | Thank you, anna! | `thank-you-anna.mp3` |
| 36 | Super. Thanks, sir. | `super-thanks-sir.mp3` |
| 37 | Okay, thank you! | `okay-thank-you.mp3` |
| 38 | Thanks, boss. | `thanks-boss.mp3` |

## When they give up waiting
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| 39 | Ayyo... what to do. | `ayyo-what-to-do.mp3` |
| 40 | Fine, I'll wait. | `fine-ill-wait.mp3` |
| 41 | Okay, okay. | `okay-okay.mp3` |
| 42 | Take your time, sir. | `take-your-time-sir.mp3` |

## Shopkeeper / cashier at the counter
_Speaker: either_

| # | Sentence | File name |
|---|---|---|
| 43 | Vanakkam! Come, come. | `vanakkam-come-come.mp3` |
| 44 | What will you have? The menu is up on the board. | `what-will-you-have-the-menu-is-up-on-the-board.mp3` |
| 45 | Vanakkam! What do you need? | `vanakkam-what-do-you-need.mp3` |
| 46 | Here you are. Enjoy! | `here-you-are-enjoy.mp3` |
| 47 | Here you go. | `here-you-go.mp3` |

## Petrol bunk attendant
_Speaker: a man (`.m`) or anyone_

| # | Sentence | File name |
|---|---|---|
| 48 | Vanakkam, sir! | `vanakkam-sir.mp3` |
| 49 | Petrol-aa? Full tank pannattuma? | `petrol-aa-full-tank-pannattuma.mp3` |
| 50 | Done, sir. | `done-sir.mp3` |
| – | That's ___ Gold coins. | _(computer voice: has the amount in it)_ |
| 51 | Thank you, come again! | `thank-you-come-again.mp3` |

## Murugan, tea master
_Speaker: a man_

| # | Sentence | File name |
|---|---|---|
| 52 | Vanakkam! Tea venuma? Ten rupees only, best in the area. | `vanakkam-tea-venuma-ten-rupees-only-best-in-the-area.mp3` |
| 53 | Signal-la full traffic today. Go slowly, okay? | `signal-la-full-traffic-today-go-slowly-okay.mp3` |

## Selvam, auto driver
_Speaker: a man_

| # | Sentence | File name |
|---|---|---|
| 54 | Where to, sir? Meter? Ha, meter is under repair. | `where-to-sir-meter-ha-meter-is-under-repair.mp3` |
| 55 | Careful, there is a big pothole near the bus stop. | `careful-there-is-a-big-pothole-near-the-bus-stop.mp3` |

## Divya, college student
_Speaker: a woman_

| # | Sentence | File name |
|---|---|---|
| 56 | Hi! I keep vehnicate running every day on my way to college. | `hi-i-keep-vehnicate-running-every-day-on-my-way-to-college.mp3` |
| 57 | Every pothole I go over ends up on the map. Pretty cool, no? | `every-pothole-i-go-over-ends-up-on-the-map-pretty-cool-no.mp3` |

## Lakshmi, neighbour
_Speaker: a woman_

| # | Sentence | File name |
|---|---|---|
| 58 | Aiyo, these speed breakers are breaking my back! | `aiyo-these-speed-breakers-are-breaking-my-back.mp3` |
| 59 | Drive slowly da, children cross here. | `drive-slowly-da-children-cross-here.mp3` |

## Kumar, traffic constable
_Speaker: a man_

| # | Sentence | File name |
|---|---|---|
| 60 | Keep left and follow the signal, please. | `keep-left-and-follow-the-signal-please.mp3` |
| 61 | If you see a bad road, drive it with vehnicate. Then they will fix it. | `if-you-see-a-bad-road-drive-it-with-vehnicate-then-they-will-fix.mp3` |
