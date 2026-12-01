#!/usr/bin/env bash
# Image contract: every shipped image must be headless.
#
# A production image must contain nothing that lets an attacker who reaches
# code execution pivot: no shell, no perl, no busybox. The image ships the
# service binary, its libraries and its configuration — nothing else.
#
# The check runs the interpreter as the container entrypoint instead of asking
# the image to look at its own filesystem: a headless image has no `ls` either,
# so a missing tool must be detected from outside. `--pull=never` keeps docker
# from silently pulling a stale image from the registry when the local build is
# missing; that would test the wrong artefact.
#
# Usage: tests/image-contract.sh IMAGE...

set -uo pipefail
# Resolve project files from this script's location so relative and absolute
# invocations read the same package and skill.
CONTRACT_ROOT="$(dirname "$(dirname "$(realpath "${BASH_SOURCE[0]}")")")"

PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

# Absence of the interpreter is the pass condition, so the image itself must be
# present — otherwise every check would "pass" on a nonexistent image.
_image_exists() {
    local image="$1"
    if docker image inspect "${image}" > /dev/null 2>&1; then
        return 0
    fi
    _fail "${image}_image_exists" "image not built — run 'npm run build' first"
    return 1
}

_no_interpreter() {
    local image="$1" path="$2" name="$3"
    shift 3
    local status
    docker run --rm --pull=never --entrypoint "${path}" "${image}" "$@" > /dev/null 2>&1
    status=$?
    # docker reports 127 when the program cannot be found; 126 means it cannot
    # be invoked, which an existing file that is not executable also gives, and
    # any other failure, 125 for a failure of docker itself, shows nothing
    case "${status}" in
    0) _fail "${image}_no_${name}" "${path} exists — image is not headless" ;;
    127) _pass "${image}_no_${name}" ;;
    *) _fail "${image}_no_${name}" "docker run ended with status ${status}, so the absence of ${path} was not shown" ;;
    esac
}

# the container reports its health itself; no event reaches this script, so the
# state is read every second, at most 30 times
# Only a container that this invocation created is inspected and removed, by
# its id: a container of the same name that already exists is none of ours. A
# docker command that creates a container prints its id; anything else is a failure.
CONTAINER_ID=""
_created_id() {
    local output="$1" last="${1##*$'\n'}"
    [[ "${last}" =~ ^[0-9a-f]{64}$ ]] && CONTAINER_ID="${last}" || CONTAINER_ID=""
    [[ -n "${CONTAINER_ID}" ]]
}

# a container that cannot be removed fails the test: it would stay behind
_remove_container() {
    local id="$1" test_name="$2" output
    if ! output=$(docker rm -f "${id}" 2>&1); then
        _fail "${test_name}_container_removed" "container ${id} could not be removed: ${output}"
    fi
}

# starts the container of a health case, the id of which is left in CONTAINER_ID;
# returns 1 and records the failure when it does not start
_start_health_container() {
    local image="$1" name="$2" output
    shift 2
    if ! output=$(docker run -d --name "openclaw-mcp-gateway-health-$$-${name}" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none --health-interval=2s \
        -e OPENCLAW_GATEWAY_TOKEN=image-contract-token-$$ -e OPENCLAW_GATEWAY_URL=http://127.0.0.1:9 \
        -e OPENCLAW_DEVICE_FILE=/tmp/device.json "$@" "${image}" 2>&1) || ! _created_id "${output}"; then
        CONTAINER_ID=""
        _fail "${image}_${name}" "the container could not be started: ${output}"
        return 1
    fi
}

# waits for the health state of the container, left in STATE
_wait_healthy() {
    local id="$1"
    STATE=""
    for _ in $(seq 1 30); do
        STATE=$(docker inspect --format '{{.State.Health.Status}}' "${id}" 2> /dev/null)
        [[ "${STATE}" == "healthy" ]] && break
        sleep 1
    done
}

_healthy() {
    local image="$1" name="$2" id
    shift 2
    _start_health_container "${image}" "${name}" "$@" || return
    id="${CONTAINER_ID}"
    _wait_healthy "${id}"
    if [[ "${STATE}" == "healthy" ]]; then
        _pass "${image}_${name}"
    else
        _fail "${image}_${name}" "health «${STATE}»: $(docker inspect --format '{{range .State.Health.Log}}{{.Output}}{{end}}' "${id}" 2>&1 | tail -n 3)"
    fi
    _remove_container "${id}" "${image}_${name}"
}

# the container must end on its own with a non-zero status and print the
# expected message; 30s is the bound for a start on a loaded machine, the
# server ends within a second when it refuses (no event marks a start that
# never ends, so the bound is the verdict for that case)
_start_refused() {
    local image="$1" name="$2" expected="$3"
    shift 3
    local container output status waited
    if ! output=$(docker create --name "openclaw-mcp-gateway-refused-$$-${name}" --label "claude.machine-run=${PACTA_LOCK_HOLDER_MACHINE:-}" --pull=never --network none \
        -e OPENCLAW_GATEWAY_TOKEN=image-contract-token-$$ -e OPENCLAW_DEVICE_FILE=/tmp/device.json "$@" "${image}" 2>&1) || ! _created_id "${output}"; then
        _fail "${image}_${name}" "the container could not be created: ${output}"
        return
    fi
    container="${CONTAINER_ID}"
    if ! output=$(docker start "${container}" 2>&1); then
        _remove_container "${container}" "${image}_${name}"
        _fail "${image}_${name}" "the container could not be started: ${output}"
        return
    fi
    status=$(timeout -k 5 30 docker wait "${container}" 2>&1)
    waited=$?
    output=$(docker logs "${container}" 2>&1)
    _remove_container "${container}" "${image}_${name}"
    if [[ ${waited} -eq 124 || ${waited} -eq 137 ]]; then
        _fail "${image}_${name}" "the server started instead of refusing: still running after 30s"
    elif [[ ${waited} -ne 0 ]]; then
        _fail "${image}_${name}" "docker wait failed: ${status}"
    elif [[ "${status}" == "0" ]]; then
        _fail "${image}_${name}" "ended with status 0: ${output}"
    elif [[ "${output}" != *"${expected}"* ]]; then
        _fail "${image}_${name}" "message «${output}» lacks «${expected}»"
    elif [[ "${output}" == *_that_must_not_be_printed* ]]; then
        _fail "${image}_${name}" "the message prints the credentials"
    else
        _pass "${image}_${name}"
    fi
}

echo "==> Image contract: headless images"

for image in "$@"; do
    _image_exists "${image}" || continue
    _no_interpreter "${image}" /bin/sh      sh      -c :
    _no_interpreter "${image}" /bin/bash    bash    -c :
    _no_interpreter "${image}" /bin/busybox busybox ls /
    _no_interpreter "${image}" /usr/bin/perl perl   -e 1
    # the agent instructions ship with the server, identical to SKILL.md here
    SHIPPED=$(docker run --rm --pull=never --entrypoint /usr/bin/node "${image}" \
        -e "process.stdout.write(require('fs').readFileSync('/app/skills/openclaw-mcp-gateway/SKILL.md', 'utf8'))" 2>&1)
    if [[ "${SHIPPED}" == "$(cat "${CONTRACT_ROOT}/SKILL.md")" ]]; then
        _pass "${image}_skill_shipped"
    else
        _fail "${image}_skill_shipped" "/app/skills/openclaw-mcp-gateway/SKILL.md missing or different from SKILL.md"
    fi
    # the image's own HEALTHCHECK turns the container healthy while the
    # OpenClaw gateway is not reachable, says so in the health output and in
    # the log, and runs without a shell, because the image has none
    # (regression: the shell form `CMD node -e …` never ran, Swarm kept the
    # task in «Starting», and the log said nothing about the gateway)
    if _start_health_container "${image}" healthy_while_gateway_unreachable; then
        NAME="${CONTAINER_ID}"
        _wait_healthy "${NAME}"
        HEALTH_OUTPUT=$(docker inspect --format '{{range .State.Health.Log}}{{.Output}}{{end}}' "${NAME}" 2>&1)
        LOG=$(docker logs "${NAME}" 2>&1)
        if [[ "${STATE}" == "healthy" && "${HEALTH_OUTPUT}" == *"not reachable"* ]]; then
            _pass "${image}_healthy_while_gateway_unreachable"
        else
            _fail "${image}_healthy_while_gateway_unreachable" "health «${STATE}»: $(tail -n 3 <<< "${HEALTH_OUTPUT}")"
        fi
        if [[ "${LOG}" == *"http://127.0.0.1:9"*"not reachable"* ]]; then
            _pass "${image}_logs_unreachable_gateway"
        else
            _fail "${image}_logs_unreachable_gateway" "log: $(tail -n 5 <<< "${LOG}")"
        fi
        _remove_container "${NAME}" "${image}_healthy_while_gateway_unreachable"
    fi
    # the check asks the address the server listens on: another port, an IPv6
    # host, padded and blank values, which the server trims and reads as unset
    _healthy "${image}" healthy_on_another_port -e OPENCLAW_MCP_PORT=4100
    _healthy "${image}" healthy_on_an_ipv6_host -e OPENCLAW_MCP_HOST=::1 -e OPENCLAW_MCP_PORT=4200
    _healthy "${image}" healthy_with_a_padded_port_and_host -e "OPENCLAW_MCP_HOST= ::1 " -e "OPENCLAW_MCP_PORT= 4300 "
    _healthy "${image}" healthy_with_a_blank_port_and_host -e "OPENCLAW_MCP_HOST=   " -e "OPENCLAW_MCP_PORT=   "
    # a gateway address with user information starts the server, and neither
    # the user name nor the password reach the log or the health output
    if _start_health_container "${image}" gateway_url_with_credentials \
        -e "OPENCLAW_GATEWAY_URL=http://user_that_must_not_be_printed:secret_that_must_not_be_printed@127.0.0.1:9/"; then
        NAME="${CONTAINER_ID}"
        _wait_healthy "${NAME}"
        SHOWN="$(docker inspect --format '{{range .State.Health.Log}}{{.Output}}{{end}}' "${NAME}" 2>&1)$(docker logs "${NAME}" 2>&1)"
        if [[ "${STATE}" == "healthy" && "${SHOWN}" == *"not reachable"* && "${SHOWN}" != *_that_must_not_be_printed* ]]; then
            _pass "${image}_gateway_url_with_credentials"
        else
            _fail "${image}_gateway_url_with_credentials" "health «${STATE}», or the output shows the credentials: $(tail -n 3 <<< "${SHOWN}")"
        fi
        _remove_container "${NAME}" "${image}_gateway_url_with_credentials"
    fi
    _start_refused "${image}" gateway_url_malformed_with_credentials "OPENCLAW_GATEWAY_URL must be an http or https address" \
        -e "OPENCLAW_GATEWAY_URL=http://user_that_must_not_be_printed:secret_that_must_not_be_printed@[bad/path?key=query_that_must_not_be_printed"
    # the server reports the version of package.json, which ships beside dist/
    PACKAGE_VERSION=$(node -p "require('${CONTRACT_ROOT}/package.json').version")
    SHIPPED_VERSION=$(docker run --rm --pull=never --entrypoint /usr/bin/node "${image}" \
        -e "process.stdout.write(JSON.parse(require('fs').readFileSync('/app/package.json', 'utf8')).version)" 2>&1)
    if [[ -n "${PACKAGE_VERSION}" && "${SHIPPED_VERSION}" == "${PACKAGE_VERSION}" ]]; then
        _pass "${image}_package_json_shipped"
    else
        _fail "${image}_package_json_shipped" "/app/package.json says «${SHIPPED_VERSION}», package.json says «${PACKAGE_VERSION}»"
    fi
done

echo ""
echo "==> Image contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
