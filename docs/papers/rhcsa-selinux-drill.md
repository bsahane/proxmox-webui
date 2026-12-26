# Mini-drill: SELinux & Firewall non-standard web port

**Time:** 15 minutes. **Total:** 100 points. **Pass mark:** 70. **Objective:** `selinux`

Work on **node1** and verify from **node2**:

- Your work is checked **after both machines restart**.
- SELinux must stay in `Enforcing` mode and `firewalld` must be active.

## 1. Serve `/srv/drill` on port `{{PORT}}` (100 points)

On **node1**, configure Apache (`httpd`) so that:

- It listens on TCP port `{{PORT}}`.
- Its document root `/srv/drill` serves `index.html` containing the exact text `Skynet SELinux drill`.
- Both SELinux file context (`httpd_sys_content_t`), SELinux port label (`http_port_t`), and `firewalld` allow `httpd` to start cleanly at boot and serve requests on port `{{PORT}}`.
- `http://<address of node1>:{{PORT}}/` opens from **node2**.
