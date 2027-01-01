# Used by "sam build". Installs the Linux build of sharp, even on a Mac.
build-ThumbnailFunction:
	cp index.mjs derive.mjs package.json "$(ARTIFACTS_DIR)"
	npm install --prefix "$(ARTIFACTS_DIR)" --omit=dev --no-audit --no-fund --no-package-lock --os=linux --cpu=x64 --libc=glibc
