# famxfb (Vercel version)

Structure (keep exactly like this):

```
api/info.js      -> /api/info   (reads a public reel page)
api/file.js      -> /api/file   (streams the video as a download)
public/          -> the website (index.html, privacy.html, config.js, consent.js)
vercel.json
package.json
```

Deploy: push this folder to GitHub, then Vercel -> Add New -> Project -> import the repo.
Framework Preset: Other. Leave Build Command and Install Command empty. Output Directory: public.
