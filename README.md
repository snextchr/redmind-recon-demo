# RedMind Recon · Demo

**اختبار اختراق لا يعطّل ما يختبره** · A pentest that doesn't break what it tests.

RedMind Recon is agent A1 of RedMind, a multi-agent AI system for internal penetration testing. It runs reconnaissance and enumeration against one authorized host inside an isolated lab. Before any tool runs, it checks the written authorization, the scope and the safety of the step. The AI only proposes one approved step at a time; the server builds and runs the command, stores every result as SHA-256 evidence and writes a PDF report.

## Try it

- **Demo dashboard:** open this site's main page.
- **Brand Hub (identity guide):** [`/brand/`](brand/)
- **Live link:** https://snextchr.github.io/redmind-recon-demo/

## What this demo is

This public copy is the real RedMind Recon dashboard running in **demo mode**. It replays a **recorded run on an isolated lab** (Metasploitable 2 on a private Docker network, 4 December 2026). Every page works: statistics, step-by-step replay, 61 findings with their evidence files, and the report.

It **cannot scan**. By design, the full tool runs only inside an authorized, isolated lab, so a public copy that scans anything would contradict the product itself. The demo video shows the same interface scanning the lab live.

| Lab run | Result |
|---|---|
| Open TCP ports | 16 |
| Tool runs | 20 (7 distinct tools) |
| Findings | 61 (45 observed, 2 unverified candidates, 14 coverage gaps) |
| Verified evidence files | 48 (SHA-256) |
| Evidence integrity | PASS |
| Exploitation | none |

The report shown here is a public excerpt (appendix removed).

## Not included

The reconnaissance engine, its gates, prompts and configuration are not published. RedMind is a graduation project at Imam Abdulrahman Bin Faisal University.

يتضمن التصميم الكامل آلية قرار مبتكرة نعمل على حمايتها فكريًا، ويسعدنا عرضها على لجنة التحكيم عند الطلب.

Live demo available on request.

## Team

Yasser Alqarni · Nawaf Najdi · Faris Al-Enezi · Azam Al-Buraiki · Esam Al-Sulaih · Adel Al-Harbi
Cybersecurity and Digital Forensics · Imam Abdulrahman Bin Faisal University
