# Proving auto-grading by hand

Build order steps 1 and 2 of [GRADING-PLAN.md](GRADING-PLAN.md). It uses one copy of your RHEL template and one throwaway lab. Your existing template and labs aren't changed, and the app needs no new permission: the [helper](../scripts/prove-grading.sh) runs on the Proxmox server itself.

Assumed here: the server is `192.168.1.208`, your RHEL template is `9000`, and `9010` is free. Change them to match yours.

## Part 0: no RHEL template? Let the app build Rocky Linux 9 ones

Rocky 9 is built to match RHEL 9, so it is good enough for this proof and for class practice. Skip this part if you have a RHEL 9 template.

**0.1.** In the app: Admin → Blueprints → New blueprint → the EX200 starter. Name it `gradeproof`. Under "No templates yet? Use temporary VMs", create the temporary templates (`9000` and `9100`) and wait for the job to finish. The Proxmox server downloads the Rocky 9 cloud image, so it needs internet access and free space.

**0.2.** On the Proxmox server, copy the template, give the copy a network address, and start it. This replaces step A2.

```bash
qm clone 9000 9010 --full 1 --name tpl-rocky9-graded
```

```bash
qm set 9010 --delete tags --ipconfig0 ip=dhcp --memory 2048
```

```bash
qm start 9010
```

Removing the tag matters: the app may replace or delete anything tagged as a temporary template.

**0.3.** In the console of 9010, sign in as root. The password is in the Notes of VM 9000 in Proxmox. Add what a normal RHEL server has and the cloud image may lack:

```bash
dnf -y install firewalld tuned lvm2 chrony cronie
```

```bash
systemctl enable --now firewalld tuned chronyd crond
```

**0.4.** Remove the ready-made repositories, because setting them up is task 1:

```bash
rm -f /etc/yum.repos.d/*.repo
```

Now do **A1**, skip A2, and carry on from **A3**. The temporary `utility` serves no packages or time, so the target in C2 is **240**.

## Part A: a template that can be graded

**A1.** On your Mac, from the project folder, copy the helper and the checks to the server:

```bash
scp scripts/prove-grading.sh docs/papers/rhcsa-practice-1.checks root@192.168.1.208:/root/
```

**A2.** On the Proxmox server, copy the template and start the copy:

```bash
qm clone 9000 9010 --full 1 --name tpl-rhel9-graded
```

```bash
qm start 9010
```

**A3.** Open the console of VM 9010, sign in as root, and run:

```bash
sed -i -E 's/^(BLACKLIST_RPC|FILTER_RPC_ARGS)=/#&/' /etc/sysconfig/qemu-ga
```

```bash
echo '(typepermissive virt_qemu_ga_t)' > /tmp/ga.cil && semodule -i /tmp/ga.cil
```

```bash
systemctl restart qemu-guest-agent
```

The first lets the agent run commands. The second relaxes SELinux for the agent only; `getenforce` must still say `Enforcing`.

**A4.** On the Proxmox server:

```bash
bash /root/prove-grading.sh probe 9010
```

**Go on only if it ends with "Ready".** If it doesn't, stop here: the design depends on this.

**A5.** In the console of 9010, clear what must be unique per machine, and shut down:

```bash
cloud-init clean --logs; rm -f /etc/ssh/ssh_host_*; truncate -s 0 /etc/machine-id; poweroff
```

**A6.** On the server, once it has stopped:

```bash
qm template 9010
```

## Part B: one throwaway lab

**Creating or deleting a lab reloads networking on the Proxmox server.** Do it when a short interruption to your other services is acceptable.

1. Admin → Blueprints → New → the EX200 starter. Call it `gradeproof`. Set `node1` and `node2` to template `9010`, and keep `utility` on your utility template (`9100`). If you did Part 0, open the same `gradeproof` blueprint and only change `node1` and `node2`. `node2` needs two extra 5 GiB disks.
2. Admin → Students: make a cohort `gradeproof` with one test student in it.
3. Admin → Labs → **Assign blueprint**: pick `gradeproof` and that student, and tick **Pin labs on their node**. Without the pin, a stopped lab is removed after a while.
4. Select the new lab and press **Pre-warm**. Pre-warm runs with your admin sign-in, so it works even if the server has no controller token. Wait until the lab is ready, then select it and press **Start**.
5. Wait 3 minutes for the first start to finish. On the server, find the three machine numbers:

```bash
qm list | grep -E 'node1|node2|utility'
```

If other labs have machines with the same names, hover over each machine in the new lab's row in Admin → Labs to see its number.

6. Check that `node1` and `node2` both say "Ready", using their numbers:

```bash
bash /root/prove-grading.sh probe 101
```

## Part C: the paper must score 0, then full marks

Below, `101 102 100` stand for `node1`, `node2` and `utility`, in that order. The helper refuses any VM without the `examlab` tag, and asks before it restarts anything.

**C1. Nothing done: must score 0.**

```bash
bash /root/prove-grading.sh grade /root/rhcsa-practice-1.checks 101 102 100
```

Any "pass" here is a check that gives away free points. Note it.

**C2. Solve [the paper](papers/rhcsa-practice-1.md) by hand, then run the same command. It must score 300.** The [answers](papers/rhcsa-practice-1.answers.md) can be pasted into `qm terminal <number>` on the server; leave it with Ctrl+O.

If `utility` doesn't serve packages and time yet, leave out tasks 1, 5 and 10, and task 14 if `tuned` isn't installed. The target is then 240, or 220 without task 14.

A task you solved correctly but that says "FAIL" is a mistake in the check. Note how you solved it.

**C3. A machine that can't start.** On `node2`, break the start on purpose, then grade again:

```bash
[ "$(hostname -s)" = node2 ] && echo '/dev/nope /nope xfs defaults 0 0' >> /etc/fstab || echo "STOP: this is $(hostname), not node2"
```

**Only ever run this inside `node2`.** On the Proxmox server itself, that line could stop the server from starting. The command checks the machine's name first for that reason.

Every `node2` check should fail. It matters whether the helper says "node2 didn't start again" or grades a half-started machine, so note which one you see.

## Part D: clean up

Delete the lab, the test student and the `gradeproof` blueprint in the app. Keep template `9010`. Then, on the server:

```bash
rm /root/prove-grading.sh /root/rhcsa-practice-1.checks
```

## Results

| Step | Expected | Result |
|---|---|---|
| A4 probe | Ready |  |
| C1 clean lab | 0 | |
| C2 solved | 300 (or 240 / 220) |  |
| C3 broken `node2` | All `node2` checks fail; 140 if C2 gave 240, because `node1` can't sign in to `node2` either | |
