#!/bin/bash
# Back up the database now. A nightly backup also runs by itself.
set -e
cd "$(dirname "$0")"
docker compose run --rm -T backup save "examlab-$(date +%F-%H%M%S)-manual"
