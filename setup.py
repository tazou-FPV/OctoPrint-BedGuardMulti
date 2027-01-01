# -*- coding: utf-8 -*-
from setuptools import setup

setup(
    name="OctoPrint-BedGuardMulti",
    version="3.2.0",
    description="Your bed's sentinel: checks the bed is clear before each print "
                "(multiple reference images, light tolerant, small-object detection).",
    long_description=open("README.md", encoding="utf-8").read(),
    long_description_content_type="text/markdown",
    author="Tazou",
    url="https://github.com/tazou-FPV/OctoPrint-BedGuardMulti",
    license="AGPL-3.0-or-later",
    packages=["octoprint_bedguard_multi"],
    include_package_data=True,
    package_data={
        "octoprint_bedguard_multi": ["templates/*.jinja2", "static/js/*.js",
                                     "translations/*/LC_MESSAGES/*"],
    },
    zip_safe=False,
    python_requires=">=3.7,<4",
    install_requires=["OctoPrint>=1.9.0", "numpy", "opencv-python-headless"],
    entry_points={
        "octoprint.plugin": ["bedguard_multi = octoprint_bedguard_multi"],
    },
)
