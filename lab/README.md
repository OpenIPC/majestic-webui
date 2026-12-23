# lab

Pages for working on cameras rather than owning one. Nothing here ships: the
firmware package and `sbin/updatewebui` both take `www/`, `sbin/` and `bin/`
only, so this costs no camera any flash.

To put it on a camera, over the WebUI that is there:

```
tar -C lab -cf - www | ssh root@<camera> 'tar -C /var -xf -'
```

| Page | What it is | Needs |
|---|---|---|
| `/cgi-bin/compare.cgi` | this camera's picture beside another XM camera's, with a color chart read off both | a majestic built with `-DWITH_NETIP_PEER=ON` |
