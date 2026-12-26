# RHCSA practice exam 1

**Time:** 3 hours. **Total:** 300 points. **Pass mark:** 210.

You have two machines to work on, `node1` and `node2`, and a server called `utility` that you don't change. Their addresses are shown beside each console. Where a task says `UTILITY`, use the address of `utility`.

- Your work is checked **after both machines restart**. Anything that doesn't survive a restart scores nothing.
- SELinux must stay in enforcing mode, and `firewalld` must be running on both machines.
- If a machine can't start, every task on it scores zero.

## 1. Package repositories (20 points)

On **both** machines, set up two repositories and make sure no other repository is needed to install packages:

- `http://UTILITY/BaseOS`
- `http://UTILITY/AppStream`

## 2. Users and groups (20 points)

On **node1**:

- Create the group `labadmins`.
- Create the users `asha` and `ravi`, both with `labadmins` as a supplementary group.
- Create the user `meera`, who must not be able to get an interactive shell and is not in `labadmins`.
- Set the password of all three to `Practice#9`.

## 3. Shared directory (20 points)

On **node1**, create `/srv/projects` so that:

- its group owner is `labadmins`
- members of `labadmins` can read, write and enter it, and nobody else can (`root` excepted)
- files created in it belong to the group `labadmins` automatically

## 4. Administrative access (20 points)

On **node1**, let every member of `labadmins` run any command with `sudo` without a password.

## 5. Web server on a non-standard port (20 points)

On **node1**, serve a web page with Apache (`httpd`):

- It listens on port `82`.
- Its document root is `/srv/web`, holding an `index.html` with the text `Exam Lab web`.
- The page opens from `node2` at `http://<address of node1>:82/`.

## 6. Scheduled job (20 points)

On **node1**, the user `ravi` must run `/usr/bin/logger lab-check` at 06:30 every Monday to Friday, using `cron`.

## 7. Find text (20 points)

On **node1**, copy every line of `/etc/services` that contains `ldap` to `/root/ldap.txt`, in the original order and with no blank lines.

## 8. Archive (20 points)

On **node1**, create `/root/ssh-config.tar.gz`, a gzip-compressed tar archive of the directory `/etc/ssh`.

## 9. Shell script (20 points)

On **node1**, write an executable script `/usr/local/bin/usershell` that takes one user name:

- For an existing user, it prints that user's login shell and exits with status 0.
- For a user that doesn't exist, it exits with status 1.
- With no user name, it prints `usage: usershell NAME` and exits with status 2.

## 10. Time synchronisation (20 points)

On **node1**, set the time service to use `UTILITY` as its only time source.

## 11. Logical volume (20 points)

On **node2**, using one of the two empty 5 GiB disks:

- Create the volume group `labvg` with a physical extent size of 8 MiB.
- Create the logical volume `data` in it, 100 extents in size.
- Format it as `ext4` and mount it at `/data` at every start.

## 12. Second logical volume (20 points)

On **node2**, create the logical volume `logs` in `labvg`, 600 MiB in size. Format it as `xfs` and mount it at `/srv/logs` at every start, **by UUID**.

## 13. Swap (20 points)

On **node2**, add 512 MiB of swap on the other empty disk, used at every start. Leave any existing swap as it is.

## 14. Tuning profile (20 points)

On **node2**, set the `tuned` profile to `throughput-performance`.

## 15. Key-based sign-in (20 points)

Create the user `asha` on **node2** as well. Then let `asha` on `node1` sign in to `node2` as `asha` over SSH with a key, without being asked for a password or passphrase.
