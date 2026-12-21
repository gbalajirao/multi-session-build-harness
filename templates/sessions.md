# Sessions

Only Session A edits this file, apart from the one rotation-log line a builder appends when a new
Session A is admitted on the owner's typed word.

## Who is who

| Letter | Role            | Model   | Standing or until | Finding ids |
| ------ | --------------- | ------- | ----------------- | ----------- |
| A      | Operations lead |         | standing          |             |
| B      | Builder         |         | standing          |             |
| D      | Builder         |         | standing          |             |
| H      | Release builder |         | until <date>      |             |
| I      | On call         |         | standing          |             |

## Who owns what

| Area | Owner (letter) | Notes |
| ---- | -------------- | ----- |
|      |                |       |

## Operations

- Sweeps at <hour> and <hour>, <time zone>. Watchdog every <n> hours.
- Rotation at a session's second evening sweep.

## Coordination rules

(Copy from `rules/CONTRIBUTING-core.md`, "Coordination between sessions", and number them. Rules
here are cited by number in commit messages.)

## Rotation log

One line per change, newest last. The push script reads the last line for each letter.

- <date>, Session <letter> is `<session id>` (<model>); the old one, `<session id>`, hands over and stops.
