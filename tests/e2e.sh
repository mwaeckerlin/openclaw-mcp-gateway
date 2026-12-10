#!/usr/bin/env bash
# End-to-end run: test client, MCP gateway and an OpenClaw gateway.
#
# Every run owns its stack: the compose project name and the server image carry
# the hash of the path of the checkout and the process id of the run, and each
# container, volume and network carries that hash as owner label. A stack with
# a resource of another owner or of none is neither used nor removed, and a
# stack whose resources cannot be listed stays. The lock of the checkout is taken before the first
# change, and the pairing of the run goes into an env file of the run, never
# into test/.env.
#
# Usage: tests/e2e.sh
set -uo pipefail
cd "$(dirname "$0")/../test"

ROOT="$(cd .. && pwd)"
export E2E_OWNER="$(printf '%s' "${ROOT}" | sha256sum | cut -c1-8)"
STACK="openclaw-mcp-gateway-e2e-${E2E_OWNER}-run$$"
export COMPOSE_PROJECT_NAME="${STACK}" E2E_SERVER_IMAGE="openclaw-mcp-gateway-e2e-server:${STACK}" E2E_CLIENT_IMAGE="openclaw-mcp-gateway-e2e-client:${STACK}"
ENV_FILE="../build/e2e-${STACK}.env"
COMPOSE=(docker compose --env-file "${ENV_FILE}")

# every container, volume and network of the stack carries this checkout's owner
# label; a listing that fails keeps the stack, and a listing without a container is
# an empty stack. Each line names the resource and its label, so one without the
# label is a line of its own with an empty owner and never vanishes from the listing.
_owned() {
    local listing line
    if ! listing=$(docker ps -a --filter "label=com.docker.compose.project=${STACK}" --format '{{.ID}}|{{.Label "openclaw-mcp-gateway.e2e-owner"}}'); then
        echo "the containers of the stack ${STACK} could not be listed, so the stack stays" >&2
        return 1
    fi
    while IFS= read -r line; do
        [[ -z "${line}" ]] && continue
        if [[ "${line#*|}" != "${E2E_OWNER}" ]]; then
            echo "the stack ${STACK} holds a container of another owner, or of none, and stays" >&2
            return 1
        fi
    done <<< "${listing}"
    local kind filter name owner
    for kind in volume network; do
        for filter in "label=com.docker.compose.project=${STACK}" "name=${STACK}_"; do
            if ! listing=$(docker "${kind}" ls --filter "${filter}" --format '{{.Name}} {{.Label "openclaw-mcp-gateway.e2e-owner"}}'); then
                echo "the ${kind}s of the stack ${STACK} could not be listed, so the stack stays" >&2
                return 1
            fi
            while read -r name owner; do
                [[ -z "${name}" ]] && continue
                # the name filter matches inside a name; only the prefix belongs to this project
                [[ "${filter}" == name=* && "${name}" != "${STACK}_"* ]] && continue
                if [[ "${owner}" != "${E2E_OWNER}" ]]; then
                    echo "the stack ${STACK} holds the ${kind} ${name} of another owner, or of none, and stays" >&2
                    return 1
                fi
            done <<< "${listing}"
        done
    done
    return 0
}
# removes the stack of this run and its images; fails when any step fails, and
# an image is removed only after the stack went, so that nothing keeps it in use
_down() {
    local image
    _owned || return 1
    if ! "${COMPOSE[@]}" down -v --remove-orphans; then
        echo "the stack ${STACK} could not be removed" >&2
        return 1
    fi
    for image in "${E2E_SERVER_IMAGE}" "${E2E_CLIENT_IMAGE}"; do
        # an image that was never built is no failure; one that exists and stays is
        if docker image inspect "${image}" > /dev/null 2>&1 && ! docker image rm "${image}" > /dev/null; then
            echo "the image ${image} could not be removed" >&2
            return 1
        fi
    done
    return 0
}

# the end of the run: the stack goes, and a stack that stays fails the run, also
# when every test passed; its env file stays for the removal by hand
_finish() {
    local status=$?
    if _down; then
        rm -f "${ENV_FILE}"
    else
        echo "FAIL  the stack ${STACK} was not removed; its env file ${ENV_FILE} stays for its removal"
        [[ ${status} -eq 0 ]] && status=1
    fi
    exit "${status}"
}

# one run of this checkout at a time, before any stack or env file changes
LOCK_FILE="${E2E_LOCK_FILE:-../build/e2e.lock}"
mkdir -p "$(dirname "${LOCK_FILE}")"
exec 9> "${LOCK_FILE}"
if ! flock -n 9; then
    echo "FAIL  another command of the end-to-end suite of this checkout runs"
    exit 1
fi

if ! node generate-pairing.mjs "${ENV_FILE}"; then
    echo "FAIL  the pairing of the run could not be generated"
    exit 1
fi

# the stack of this run holds nothing of another owner before anything starts,
# and nothing starts after a failed removal; only a run that wrote its own env
# file removes it and the stack it starts
trap _finish EXIT
if ! _down; then
    echo "FAIL  the stack ${STACK} is not empty and could not be cleared, so nothing starts"
    exit 1
fi
RESULT=1
if "${COMPOSE[@]}" build \
    && "${COMPOSE[@]}" up -d --wait openclaw mcp-gateway; then
    # the address of the OpenClaw gateway on the network that only the MCP gateway shares; the test client must not reach it
    GATEWAY_ADDRESS=$(docker inspect --format "{{(index .NetworkSettings.Networks \"${STACK}_openclaw-mcp-gateway\").IPAddress}}" "$("${COMPOSE[@]}" ps -q openclaw)")
    if [[ -z "${GATEWAY_ADDRESS}" ]]; then
        echo "FAIL  the address of the OpenClaw gateway could not be read"
    else
        "${COMPOSE[@]}" run --rm --no-deps -e "OPENCLAW_GATEWAY_ADDRESS=${GATEWAY_ADDRESS}" test-client
        RESULT=$?
    fi
else
    echo "FAIL  the stack could not be built or started"
fi
if [[ ${RESULT} -ne 0 ]]; then
    "${COMPOSE[@]}" logs --no-color --tail 200
fi
exit "${RESULT}"
