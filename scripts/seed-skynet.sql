-- Idempotent seed for Skynet Linux Training Institute (Nashik):
--   1. Populates Settings -> Institute (name, tagline, phone, address, signatory) without overwriting other app_settings keys.
--   2. Upserts the 7 core training programs with structured Markdown syllabi (ready for /courses and the per-batch Syllabus Progress Tracker).
--      show_fee defaults to FALSE so public pricing is only shown on courses the owner explicitly opts in under Owner -> Courses.

BEGIN;

INSERT INTO app_settings (id, value, updated_at)
VALUES (
  1,
  jsonb_build_object(
    'institute',
    jsonb_build_object(
      'name', 'Skynet Linux Training Institute',
      'tagline', 'Hands-on Red Hat Linux, OpenShift, Ansible, AWS Cloud & DevOps training on real lab machines — Authorized Red Hat Certification Exam Center in Nashik.',
      'phone', '+91 98816 99810',
      'address', '2nd Floor, Sonai Society, Gangapur Rd, near Akashwani Tower, Uday Nagar, Nashik, Maharashtra 422013',
      'signatory', 'Kishor Ahire, Director'
    )
  ),
  NOW()
)
ON CONFLICT (id) DO UPDATE
SET value = jsonb_set(
      COALESCE(app_settings.value, '{}'::jsonb),
      '{institute}',
      jsonb_build_object(
        'name', 'Skynet Linux Training Institute',
        'tagline', 'Hands-on Red Hat Linux, OpenShift, Ansible, AWS Cloud & DevOps training on real lab machines — Authorized Red Hat Certification Exam Center in Nashik.',
        'phone', '+91 98816 99810',
        'address', '2nd Floor, Sonai Society, Gangapur Rd, near Akashwani Tower, Uday Nagar, Nashik, Maharashtra 422013',
        'signatory', 'Kishor Ahire, Director'
      ),
      true
    ),
    updated_at = NOW();

INSERT INTO courses (name, duration, fee, instalments, blueprint_id, active, summary, syllabus, modes, listed, show_fee)
VALUES
(
  'RHCSA — Red Hat System Administration (EX200)',
  '2 months',
  15000,
  2,
  (SELECT id FROM blueprints WHERE slug = 'ex200' LIMIT 1),
  TRUE,
  'Master enterprise Linux administration from scratch on dedicated RHEL lab machines and prepare for the hands-on EX200 certification exam at our centre.',
  E'## Module 1: Essential Command Line & File Management\n- Access the shell prompt, navigate the filesystem hierarchy and manage files\n- Use grep, regular expressions, I/O redirection, pipes and vim\n- Archive, compress and transfer files securely over SSH and rsync\n\n## Module 2: Users, Permissions & Software Repositories\n- Create, modify and delete local users, supplementary groups and password policies\n- Configure standard permissions, SUID/SGID/sticky bit, ACLs and passwordless sudo\n- Configure DNF/YUM BaseOS and AppStream repositories and manage RPM packages\n\n## Module 3: Storage, LVM & Filesystems\n- Partition disks, create ext4/XFS filesystems and mount persistently by UUID in /etc/fstab\n- Create and resize LVM physical volumes, volume groups, logical volumes and swap\n- Configure autofs, NFS mounts and layered storage\n\n## Module 4: Networking, Services, SELinux & Containers\n- Configure IPv4/IPv6 networking, hostnames, DNS resolution and chrony NTP time sync\n- Manage systemd units, targets, boot recovery (rd.break), cron jobs and systemd timers\n- Enforce SELinux modes, file contexts, port labels, booleans and firewalld rules\n- Run rootless Podman containers as systemd services with persistent volumes\n- Sit full-length timed EX200 mock exams with reboot verification',
  'both',
  TRUE,
  FALSE
),
(
  'RHCE — Red Hat Enterprise Linux Automation with Ansible (EX294)',
  '6 weeks',
  16000,
  2,
  NULL,
  TRUE,
  'Automate multi-node Red Hat Enterprise Linux fleets with Ansible playbooks, roles, collections and RHEL System Roles for the EX294 exam.',
  E'## Module 1: Ansible Core & Inventories\n- Configure Ansible control node, ansible.cfg, static/dynamic inventories and privilege escalation\n- Run ad-hoc commands and inspect module documentation with ansible-doc\n\n## Module 2: Playbooks, Variables, Facts & Control Flow\n- Write idempotent multi-play YAML playbooks for packages, users, services and files\n- Manage host/group variables, Ansible facts, magic variables and Ansible Vault secrets\n- Use loops, conditionals (when), handlers, blocks/rescue error handling and Jinja2 templates\n\n## Module 3: Roles, Content Collections & RHEL System Roles\n- Author reusable roles, install Ansible Galaxy roles and Red Hat Content Collections\n- Automate storage, LVM, SELinux, firewall, networking and time sync via RHEL System Roles\n- Practice timed EX294 multi-node automation mock exams',
  'both',
  TRUE,
  FALSE
),
(
  'Red Hat OpenShift Administration (EX280)',
  '6 weeks',
  22000,
  2,
  NULL,
  TRUE,
  'Deploy, secure, scale and troubleshoot containerized enterprise workloads on Red Hat OpenShift Container Platform and prepare for EX280.',
  E'## Module 1: OpenShift Architecture, CLI & Access Control\n- Navigate OpenShift cluster architecture, Control Plane, Operators and the oc CLI\n- Configure HTPasswd/OAuth identity providers, cluster RBAC roles, groups and service accounts\n- Manage projects, resource quotas, limit ranges and secrets/configmaps\n\n## Module 2: Application Deployment, Networking & TLS Routes\n- Deploy applications from container images, templates, Helm and Source-to-Image (S2I)\n- Expose services via HTTP and edge/passthrough/re-encrypt TLS Routes\n- Isolate workloads using Kubernetes NetworkPolicies and debug pod connectivity\n\n## Module 3: Storage, Scaling, Scheduling & Troubleshooting\n- Provision PersistentVolumeClaims (PVCs) and attach stateful storage to deployments\n- Configure liveness/readiness probes, HorizontalPodAutoscalers, node selectors and taints\n- Troubleshoot degraded operators, image pull errors, crash loops and EX280 mock scenarios',
  'both',
  TRUE,
  FALSE
),
(
  'Ansible Infrastructure & DevOps Automation',
  '1 month',
  12000,
  2,
  NULL,
  TRUE,
  'Practical configuration management and zero-downtime server provisioning across Linux and cloud environments using Ansible.',
  E'## Module 1: Foundations & Ad-Hoc Operations\n- Agentless SSH architecture, inventory design and host pattern targeting\n- File, package, user and service modules for day-one server hardening\n\n## Module 2: Playbook Engineering & Templating\n- Structured playbooks, Jinja2 configuration templates, handlers and rolling updates\n- Protecting credentials and API keys with Ansible Vault\n\n## Module 3: Production Roles & Cloud Integration\n- Modular role structure, Galaxy collections, tags and check/diff dry runs\n- Automating web stacks, databases and AWS instances end-to-end',
  'both',
  TRUE,
  FALSE
),
(
  'AWS Cloud Computing & Solutions Architect',
  '2.5 months',
  18000,
  2,
  NULL,
  TRUE,
  'Design, deploy and secure production cloud infrastructure on Amazon Web Services with hands-on labs covering compute, networking, storage and IAM.',
  E'## Module 1: IAM & Cloud Networking (VPC)\n- AWS global infrastructure, IAM users/roles/policies, MFA and least-privilege security\n- Custom VPCs, public/private subnets, Internet Gateways, NAT Gateways, Route Tables and VPC Peering\n- Security Groups, NACLs and site-to-site / Bastion access patterns\n\n## Module 2: Compute, Load Balancing & Storage\n- EC2 instance sizing, AMIs, EBS volumes/snapshots, EFS and user-data bootstrap scripts\n- Application & Network Load Balancers (ALB/NLB) and Auto Scaling Groups\n- S3 bucket policies, versioning, lifecycle rules, Glacier archiving and CloudFront CDN\n\n## Module 3: Databases, Serverless, Monitoring & Architecture\n- Managed RDS Multi-AZ, Read Replicas, DynamoDB and automated backup/restore\n- Route 53 DNS routing policies, ACM SSL certificates, Lambda and EventBridge\n- CloudWatch metrics/alarms, CloudTrail auditing, Cost Explorer and Well-Architected labs',
  'both',
  TRUE,
  FALSE
),
(
  'DevOps Engineering & Cloud-Native Bootcamp',
  '3 months',
  28000,
  3,
  NULL,
  TRUE,
  'End-to-end DevOps pipeline engineering: Linux, Git, CI/CD, Docker, Kubernetes, Ansible, Terraform and production observability.',
  E'## Module 1: Linux Systems, Git & CI/CD Pipelines\n- Linux server essentials, Bash scripting and Git branching/PR workflows\n- Continuous Integration & Delivery with Jenkins declarative pipelines and GitHub Actions\n- Artifact builds, code quality checks and automated deployments\n\n## Module 2: Containers & Kubernetes Orchestration\n- Dockerfiles, multi-stage builds, image security, Compose and container registries\n- Kubernetes pods, deployments, services, Ingress, ConfigMaps, Secrets and PVCs\n- Packaging and releasing microservices with Helm charts\n\n## Module 3: Infrastructure as Code & Observability\n- Provisioning cloud networks and clusters declaratively with Terraform modules and remote state\n- Configuration management with Ansible post-provisioning hooks\n- Production monitoring, alerting and dashboards with Prometheus, Alertmanager and Grafana',
  'both',
  TRUE,
  FALSE
),
(
  'Python for Linux, Cloud & DevOps Automation',
  '6 weeks',
  12000,
  2,
  NULL,
  TRUE,
  'Write clean Python automation scripts, CLI utilities, REST API integrations and AWS Boto3 workflows tailored for sysadmins and DevOps engineers.',
  E'## Module 1: Core Python Programming\n- Variables, strings, lists, dictionaries, sets, comprehensions and control flow\n- Functions, modules, virtual environments (venv), packaging and exception handling\n\n## Module 2: System & Network Automation\n- File/log parsing, regular expressions, pathlib, shutil and OS process execution (subprocess)\n- Working with JSON, YAML, CSV and argparse/Click command-line tools\n- Remote SSH command execution and file transfers using Paramiko/Fabric\n\n## Module 3: REST APIs & Cloud Scripting\n- Consuming webhooks and REST APIs with requests (pagination, auth, retries)\n- Automating AWS EC2, S3 and IAM operations with Boto3 and scheduled cron/systemd jobs',
  'both',
  TRUE,
  FALSE
)
ON CONFLICT (name) DO UPDATE
SET duration     = EXCLUDED.duration,
    blueprint_id = COALESCE(courses.blueprint_id, EXCLUDED.blueprint_id),
    active       = TRUE,
    summary      = EXCLUDED.summary,
    syllabus     = EXCLUDED.syllabus,
    modes        = EXCLUDED.modes,
    listed       = TRUE;

COMMIT;
