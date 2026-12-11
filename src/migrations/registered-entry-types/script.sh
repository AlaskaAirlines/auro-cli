#!/bin/bash

node "$(dirname "$0")/migration.js"

npx npm-check-updates -f "/^@aurodesignsystem/auro-cli$/" -u --install always
