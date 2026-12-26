# RHCSA practice exam 1: answers

For instructors. Never share this with students. One way to solve each task; others can be just as right.

`NODE1`, `NODE2` and `UTILITY` stand for the machines' addresses. Run everything as root unless it says otherwise.

## node1

### 2. Users and groups

```bash
groupadd labadmins
useradd -G labadmins asha
useradd -G labadmins ravi
useradd -s /sbin/nologin meera
printf '%s:Practice#9\n' asha ravi meera | chpasswd
```

### 3. Shared directory

```bash
mkdir -p /srv/projects
chgrp labadmins /srv/projects
chmod 2770 /srv/projects
```

### 4. Administrative access

```bash
echo '%labadmins ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/labadmins
chmod 440 /etc/sudoers.d/labadmins
visudo -c
```

### 6. Scheduled job

```bash
echo '30 6 * * 1-5 /usr/bin/logger lab-check' | crontab -u ravi -
systemctl enable --now crond
```

### 7. Find text

```bash
grep ldap /etc/services > /root/ldap.txt
```

### 8. Archive

```bash
tar -czf /root/ssh-config.tar.gz /etc/ssh
```

### 9. Shell script

```bash
cat > /usr/local/bin/usershell <<'END'
#!/bin/bash
if [ $# -eq 0 ]; then
  echo 'usage: usershell NAME'
  exit 2
fi
entry=$(getent passwd "$1") || exit 1
echo "${entry##*:}"
END
chmod 755 /usr/local/bin/usershell
```

## node2

Run `lsblk` first. The two empty 5 GiB disks are expected to be `vda` and `vdb`. **If they have other names, change them below**: these commands erase the disks they name.

### 11. Logical volume

```bash
vgcreate -s 8M labvg /dev/vda
lvcreate -y -l 100 -n data labvg
mkfs.ext4 /dev/labvg/data
mkdir -p /data
echo '/dev/labvg/data /data ext4 defaults 0 0' >> /etc/fstab
```

### 12. Second logical volume

```bash
lvcreate -y -L 600M -n logs labvg
mkfs.xfs /dev/labvg/logs
mkdir -p /srv/logs
echo "UUID=$(blkid -s UUID -o value /dev/labvg/logs) /srv/logs xfs defaults 0 0" >> /etc/fstab
```

### 13. Swap

```bash
echo 'size=512M, type=swap' | sfdisk --label gpt /dev/vdb
udevadm settle
mkswap /dev/vdb1
echo "UUID=$(blkid -s UUID -o value /dev/vdb1) none swap defaults 0 0" >> /etc/fstab
```

Check tasks 11 to 13 before any restart. A mistake in `/etc/fstab` can stop the machine from starting.

```bash
systemctl daemon-reload
mount -a
swapon -a
findmnt /data; findmnt /srv/logs; swapon --show
```

### 14. Tuning profile

```bash
systemctl enable --now tuned
tuned-adm profile throughput-performance
```

### 15. Key-based sign-in

On **node2**:

```bash
useradd asha
echo 'asha:Practice#9' | chpasswd
```

On **node1**, as `asha` (`su - asha`):

```bash
ssh-keygen -t ed25519 -N '' -f ~/.ssh/id_ed25519
ssh-copy-id asha@NODE2
ssh asha@NODE2 hostname
```

If `ssh-copy-id` says `Permission denied (publickey…)`, `node2` refuses password sign-in, which is common on cloud images. On **node2**, allow it and try again:

```bash
echo 'PasswordAuthentication yes' > /etc/ssh/sshd_config.d/01-lab.conf
systemctl restart sshd
```

## Tasks that need a working utility server

### 1. Package repositories (both machines)

```bash
cat > /etc/yum.repos.d/lab.repo <<'END'
[baseos]
name=BaseOS
baseurl=http://UTILITY/BaseOS
enabled=1
gpgcheck=0

[appstream]
name=AppStream
baseurl=http://UTILITY/AppStream
enabled=1
gpgcheck=0
END
dnf repolist
```

### 5. Web server on a non-standard port (node1)

```bash
dnf -y install httpd policycoreutils-python-utils
mkdir -p /srv/web
echo 'Exam Lab web' > /srv/web/index.html
cat > /etc/httpd/conf.d/lab.conf <<'END'
Listen 82
<VirtualHost *:82>
  DocumentRoot /srv/web
</VirtualHost>
<Directory /srv/web>
  Require all granted
</Directory>
END
semanage port -a -t http_port_t -p tcp 82
semanage fcontext -a -t httpd_sys_content_t '/srv/web(/.*)?'
restorecon -Rv /srv/web
firewall-cmd --permanent --add-port=82/tcp
firewall-cmd --reload
systemctl enable --now httpd
```

### 10. Time synchronisation (node1)

```bash
sed -i -E 's/^(pool|server|sourcedir)/#&/' /etc/chrony.conf
echo 'server UTILITY iburst' >> /etc/chrony.conf
systemctl enable chronyd
systemctl restart chronyd
chronyc sources
```
