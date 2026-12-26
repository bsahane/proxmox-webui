#!/bin/bash
# Try auto-grading by hand, before any of it is built (docs/GRADING-PLAN.md, build order 1 and 2).
# Run as root on the Proxmox server that holds the lab:
#
#   ./prove-grading.sh probe VMID                             can the guest agent run checks? changes nothing
#   ./prove-grading.sh grade CHECKS NODE1 NODE2 UTILITY       restart node1 and node2, run the checks, print the score
set -u
die() { echo "$*" >&2; exit 1; }

# Run stdin as a root script in guest $1 and print its output. $2 = time limit in seconds.
guest() {
  local json
  json=$(qm guest exec "$1" --pass-stdin 1 --timeout "$2" -- /bin/bash -s) || return 1
  perl -MJSON::PP -0777 -ne '
    binmode STDOUT, ":utf8";
    my $r = decode_json($_);
    print $r->{"out-data"} // "";
    print STDERR $r->{"err-data"} // "";
    if (!$r->{exited}) { print STDERR "still running at the time limit\n"; exit 1 }' <<<"$json"
}

probe() {
  local out
  qm guest cmd "$1" ping >/dev/null || die "VM $1: the guest agent doesn’t answer. Is the VM running, with qemu-guest-agent installed and Options > QEMU Guest Agent on?"
  echo "ok    the agent answers"
  out=$(guest "$1" 60 <<'IN'
t() { if eval "$2" >/dev/null 2>/tmp/probe.err; then echo "ok    $1"; else echo "FAIL  $1: $(head -c 200 /tmp/probe.err | tr '\n' ' ')"; fi; }
echo "      $(. /etc/os-release; echo "$PRETTY_NAME"), SELinux $(getenforce), agent runs as $(id -Z 2>/dev/null)"
t 'runs as root'             '[ "$(id -u)" = 0 ]'
t 'SELinux is enforcing'     '[ "$(getenforce)" = Enforcing ]'
t 'reads /etc/shadow'        'head -1 /etc/shadow | grep -q :'
t 'reads /root'              'ls /root'
t 'reads disks and LVM'      'lsblk && { ! command -v vgs || vgs; }'
t 'talks to systemd'         'systemctl is-active sshd'
t 'reads crontabs'           'ls /var/spool/cron'
t 'reads sudo rules'         'sudo -l -U root'
t 'runs as another user'     'runuser -u nobody -- true'
t 'has python3 with crypt'   'python3 -W ignore -c "import crypt"'
t 'talks to firewalld'       '! systemctl -q is-active firewalld || firewall-cmd --state'
rm -f /tmp/probe.err
echo END
IN
) || die "VM $1: the agent answers but refused to run a command. Check /etc/sysconfig/qemu-ga in the guest."
  grep -v '^END$' <<<"$out"
  grep -q '^END$' <<<"$out" || die "The script was cut short, so this result can’t be trusted."
  if grep -q '^FAIL' <<<"$out"; then die "Not ready: fix the FAIL lines, then probe again."; fi
  echo "Ready: this VM can be graded."
}

ip_of() { qm config "$1" | sed -nE 's/^ipconfig0:.*ip=([0-9.]+).*/\1/p'; }

# The checks for one machine as a single script. Every check gets its own bash, no stdin and 30 seconds.
build() { # checks-file machine
  local n=0 wanted='' head='' body='' line
  echo "export LC_ALL=C HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin EL_IP_node1=$IP1 EL_IP_node2=$IP2 EL_IP_utility=$IPU"
  flush() {
    [ -n "$wanted" ] && printf 'timeout 30 bash -c "$(echo %s | base64 -d)" </dev/null >/dev/null 2>&1; echo "%s %s $?"\n' "$(printf %s "$body" | base64 | tr -d '\n')" "$NONCE" "$n"
    body=''
  }
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^##\ [0-9]+\ ([a-z0-9-]+)\ [0-9]+\  ]]; then
      flush; n=$((n + 1)); wanted=''; [ "${BASH_REMATCH[1]}" = "$2" ] && wanted=1
    else body+="$line"$'\n'; fi
  done <"$1"
  flush
  echo "echo '$NONCE END'"
}

back_up() { # wait up to 5 minutes for the agent after a restart
  local i
  for ((i = 0; i < 60; i++)); do qm guest cmd "$1" ping >/dev/null 2>&1 && return 0; sleep "${POLL:-5}"; done
  return 1
}

grade() {
  local checks=$1 id name answer out results='' n=0 got=0 max=0 task machine points label code silent=''
  [ -r "$checks" ] || die "Can’t read $checks."
  for id in "$2" "$3" "$4"; do
    qm config "$id" | grep -qE '^tags:.*\bexamlab\b' || die "VM $id isn’t tagged examlab, so it isn’t a lab machine. Nothing was touched."
    [ -n "$(ip_of "$id")" ] || die "VM $id has no address in its cloud-init settings."
  done
  IP1=$(ip_of "$2") IP2=$(ip_of "$3") IPU=$(ip_of "$4") NONCE=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
  for id in "$2" "$3"; do echo "Will restart VM $id: $(qm config "$id" | sed -n 's/^name: //p')"; done
  read -rp 'Type yes to continue: ' answer; [ "$answer" = yes ] || die 'Stopped. Nothing was touched.'

  for id in "$2" "$3"; do qm reboot "$id" --timeout 120 || qm reset "$id"; done
  for name in node1 node2; do
    [ $name = node1 ] && id=$2 || id=$3
    echo "Waiting for $name…"
    if ! back_up "$id"; then echo "$name didn’t start again: its checks score 0. Look at its console (often /etc/fstab)."; silent+=" $name"; fi
  done
  sleep "${SETTLE:-20}"
  for name in node1 node2; do
    [[ "$silent" == *" $name"* ]] && continue
    [ $name = node1 ] && id=$2 || id=$3
    echo "Checking $name…"
    out=$(build "$checks" $name | guest "$id" 900) || die "$name: the checks couldn’t run, so nothing was scored."
    grep -qx "$NONCE END" <<<"$out" || die "$name: the script was cut short, so nothing was scored."
    results+="$out"$'\n'
  done

  echo
  while read -r _ task machine points label; do
    n=$((n + 1)); max=$((max + points))
    code=$(awk -v k="$NONCE" -v n=$n '$1 == k && $2 == n {print $3}' <<<"$results")
    if [ "$code" = 0 ]; then got=$((got + points)); printf 'pass  '; else printf 'FAIL  '; fi
    printf '%2s. %-6s %3s pts  %s\n' "$task" "$machine" "$points" "$label"
  done < <(grep -E '^## [0-9]+ ' "$checks")
  echo; echo "Score: $got of $max"
}

case "${1:-} $#" in
  'probe 2') probe "$2" ;;
  'grade 5') grade "$2" "$3" "$4" "$5" ;;
  *) sed -n '2,6p' "$0"; exit 1 ;;
esac
