$(function () {
    function BedGuardMultiViewModel(parameters) {
        var self = this;
        var PLUGIN = "bedguard_multi";
        var TAB = "#tab_plugin_bedguard_multi";

        self.zone = ko.observableArray([]);
        self.seuil = ko.observable(90);
        self.action = ko.observable("pause");
        self.references = ko.observableArray([]);
        self.nouveauNom = ko.observable("");
        self.resultat = ko.observable(null);
        self.occupe = ko.observable(false);
        self.horodatage = ko.observable(Date.now());
        self.horodatageTest = ko.observable(Date.now());
        self.etatImprimante = parameters[0];
        self.surveillance = ko.observable(null);

        // « Position photo » bouge l'imprimante : interdit pendant une impression (ou une pause)
        self.peutBouger = ko.pureComputed(function () {
            var ps = self.etatImprimante;
            var occupee = ps && (ps.isPrinting() || ps.isPaused());
            return !self.occupe() && !occupee;
        });

        // ---------- encart « Surveillance » ----------
        var URL_NOTIFY = "https://github.com/tazou-FPV/OctoPrint-BedGuardNotify";

        // langue de l'interface OctoPrint (Réglages > Appearance)
        var LANGUE = String(LOCALE || "en").replace("_", "-");

        var FRANCAIS = LANGUE.indexOf("fr") === 0;

        function pourcent(valeur) {
            return valeur + (FRANCAIS ? " %" : "%");
        }

        function quand(ts) {
            var d = new Date(ts), maintenant = new Date();
            var heure = d.toLocaleTimeString(LANGUE, { hour: "2-digit", minute: "2-digit" });
            if (d.toDateString() === maintenant.toDateString()) {
                return babel.format(gettext("today at %(time)s"), { time: heure });
            }
            var jour = d.toLocaleDateString(LANGUE, { day: "2-digit", month: FRANCAIS ? "2-digit" : "short" });
            return babel.format(gettext("on %(date)s at %(time)s"), { date: jour, time: heure });
        }

        // erreurs connues du plugin : traduites d'après leur code ; les autres s'affichent telles quelles
        self.texteErreur = function (r) {
            if (!r || !r.erreur) return "";
            switch (r.erreur_code) {
                case "aucune_reference": return gettext("no reference saved");
                case "zone": return gettext("the zone is empty or outside the image");
                case "photo": return babel.format(gettext("unreadable photo from %(url)s"), r.erreur_params || {});
                default: return r.erreur;
            }
        };

        self.titrePosition = ko.pureComputed(function () {
            return self.peutBouger()
                ? gettext("Head to the left, bed at Y197")
                : gettext("Unavailable during a print");
        });
        self.textePoints = ko.pureComputed(function () {
            return babel.format(gettext("Points: %(count)s / 4"), { count: self.zone().length });
        });
        self.texteVerdict = ko.pureComputed(function () {
            var r = self.resultat();
            return r && r.ok
                ? gettext("Bed considered EMPTY")
                : gettext("Bed considered NOT EMPTY");
        });

        self.texteAvant = ko.pureComputed(function () {
            var s = self.surveillance();
            var t = gettext("<strong>BedGuard Multi</strong> checks that the bed is empty at <code>@BEDGUARD</code>, before heating.");
            if (!s) return t;
            var d = s.dernier;
            if (!d) return t + "<br><span class='muted'>" + gettext("No check recorded yet.") + "</span>";
            var origine = d.auto ? gettext("print check") : gettext("manual test");
            var ligne;
            if (d.erreur) {
                ligne = "⚠️ " + babel.format(gettext("Last check: <span class='text-error'>error</span> (%(error)s)"), { error: _.escape(self.texteErreur(d)) });
            } else if (d.ok) {
                ligne = "✅ " + babel.format(
                    gettext("Last check: <span class='text-success'>bed empty</span>, score <strong>%(score)s</strong> (threshold %(threshold)s, ref. “%(ref)s”)"),
                    { score: pourcent(d.score), threshold: d.seuil, ref: _.escape(d.ref) });
            } else {
                ligne = "❌ " + babel.format(
                    gettext("Last check: <span class='text-error'>bed NOT empty?</span>, score <strong>%(score)s</strong> (threshold %(threshold)s)"),
                    { score: pourcent(d.score), threshold: d.seuil });
            }
            if (d.auto && !d.ok) {
                ligne += " → " + (d.action === "cancel" ? gettext("print cancelled") : gettext("print paused"));
            }
            return t + "<br>" + ligne + "<br><span class='muted'>" + quand(d.horodatage) + " · " + origine + "</span>";
        });

        self.textePendant = ko.pureComputed(function () {
            var s = self.surveillance();
            if (!s) return "…";
            var pz = s.pinozcam || {};
            if (!pz.installe) {
                return "⚪ " + gettext("No monitoring during the print (PiNozCam is not installed). BedGuard only acts at the start.");
            }
            if (!pz.actif) return "⚠️ " + gettext("<strong>PiNozCam</strong> is installed but disabled: nothing is monitoring the print.");
            var t;
            if (s.pause) t = "⏸️ " + gettext("Print paused. <strong>PiNozCam</strong> will resume monitoring when the print resumes.");
            else if (s.impression) t = "🟢 " + gettext("<strong>PiNozCam</strong> is monitoring the current print (AI on the camera).");
            else t = gettext("<strong>PiNozCam</strong> ready: it will monitor the next print (AI on the camera).");
            var details = [];
            if (pz.action_num === 1) details.push(gettext("on a defect: pause"));
            else if (pz.action_num !== undefined) details.push(babel.format(gettext("on a defect: setting no. %(number)s"), { number: _.escape(pz.action_num) }));
            if (pz.delai_min) details.push(babel.format(gettext("starts %(minutes)s min after the beginning"), { minutes: pz.delai_min }));
            if (details.length) t += "<br><span class='muted'>" + details.join(" · ") + "</span>";
            return t;
        });

        self.texteAlertes = ko.pureComputed(function () {
            var s = self.surveillance();
            if (!s) return "…";
            var nt = s.notify || {};
            if (!nt.installe) {
                return "⚪ " + babel.format(
                    gettext("No phone alerts. Install %(link)s: a single Telegram bot for BedGuard, PiNozCam and pauses."),
                    { link: "<a href='" + URL_NOTIFY + "' target='_blank' rel='noopener'>BedGuard Notify</a>" });
            }
            if (!nt.actif) return "⚠️ " + gettext("<strong>BedGuard Notify</strong> is installed but disabled.");
            if (nt.token && nt.chat) {
                return "✅ " + gettext("<strong>BedGuard Notify</strong>: Telegram alerts active (photo + reason + buttons) for BedGuard, PiNozCam and pauses.");
            }
            if (nt.token) {
                return "⚠️ " + gettext("<strong>BedGuard Notify</strong>: bot saved, but your chat has not been detected yet. Send <code>/start</code> to the bot, then click “Détecter” in its settings.");
            }
            return "⚠️ " + gettext("<strong>BedGuard Notify</strong> installed but not configured: paste the bot token in its settings.");
        });

        self.chargerSurveillance = function () {
            OctoPrint.simpleApiGet(PLUGIN).done(function (r) {
                self.surveillance(r.surveillance || null);
            });
        };

        self.imageUrl = function (nom, ts) {
            return BASEURL + "plugin/" + PLUGIN + "/image/" + encodeURIComponent(nom) + "?t=" + (ts || self.horodatage());
        };
        self.apercuUrl = ko.pureComputed(function () {
            return self.imageUrl("apercu", self.horodatage());
        });
        self.testUrl = ko.pureComputed(function () {
            return self.imageUrl("dernier_test", self.horodatageTest());
        });

        // ---------- dessin de la zone ----------
        self.redessiner = function () {
            var img = document.getElementById("bcm_apercu");
            var canvas = document.getElementById("bcm_canvas");
            if (!img || !canvas || !img.naturalWidth || !img.clientWidth) return;
            canvas.width = img.clientWidth;
            canvas.height = img.clientHeight;
            var ech = img.clientWidth / img.naturalWidth;
            var ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            var pts = self.zone();
            if (!pts.length) return;
            ctx.strokeStyle = "#00ff00";
            ctx.fillStyle = "rgba(0, 255, 0, 0.15)";
            ctx.lineWidth = 2;
            ctx.beginPath();
            pts.forEach(function (p, i) {
                var x = p[0] * ech, y = p[1] * ech;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            });
            if (pts.length >= 3) { ctx.closePath(); ctx.fill(); }
            ctx.stroke();
            ctx.fillStyle = "#00ff00";
            ctx.font = "12px sans-serif";
            pts.forEach(function (p, i) {
                var x = p[0] * ech, y = p[1] * ech;
                ctx.fillRect(x - 4, y - 4, 8, 8);
                ctx.fillText(String(i + 1), x + 6, y - 6);
            });
        };

        // clic = ajoute un coin (jusqu'à 4) ; glisser un coin = le déplacer
        self.indexGlisse = null;

        self.position = function (event) {
            var img = document.getElementById("bcm_apercu");
            var canvas = document.getElementById("bcm_canvas");
            if (!img || !img.naturalWidth || !img.clientWidth) return null;
            var rect = canvas.getBoundingClientRect();
            var ech = img.naturalWidth / img.clientWidth;
            var x = Math.min(Math.max(event.clientX - rect.left, 0), img.clientWidth);
            var y = Math.min(Math.max(event.clientY - rect.top, 0), img.clientHeight);
            return { ecran: [x, y], image: [Math.round(x * ech), Math.round(y * ech)], ech: ech };
        };

        self.installerSouris = function () {
            var canvas = document.getElementById("bcm_canvas");
            if (!canvas || canvas.dataset.bcm) return;
            canvas.dataset.bcm = "1";

            canvas.addEventListener("pointerdown", function (event) {
                var pos = self.position(event);
                if (!pos) return;
                var pts = self.zone().slice();
                // un coin à moins de 12 px ? on l'attrape
                var proche = null, distMin = 12;
                pts.forEach(function (p, i) {
                    var d = Math.hypot(p[0] / pos.ech - pos.ecran[0], p[1] / pos.ech - pos.ecran[1]);
                    if (d <= distMin) { distMin = d; proche = i; }
                });
                if (proche !== null) {
                    self.indexGlisse = proche;
                    canvas.setPointerCapture(event.pointerId);
                } else if (pts.length < 4) {
                    pts.push(pos.image);
                    self.zone(pts);
                    self.indexGlisse = pts.length - 1;
                    canvas.setPointerCapture(event.pointerId);
                }
                self.redessiner();
                event.preventDefault();
            });

            canvas.addEventListener("pointermove", function (event) {
                var pos = self.position(event);
                if (!pos) return;
                if (self.indexGlisse !== null) {
                    var pts = self.zone().slice();
                    pts[self.indexGlisse] = pos.image;
                    self.zone(pts);
                    self.redessiner();
                } else {
                    // curseur : main sur un coin, croix ailleurs
                    var surCoin = self.zone().some(function (p) {
                        return Math.hypot(p[0] / pos.ech - pos.ecran[0], p[1] / pos.ech - pos.ecran[1]) <= 12;
                    });
                    canvas.style.cursor = surCoin ? "move" : (self.zone().length < 4 ? "crosshair" : "default");
                }
            });

            var lacher = function () { self.indexGlisse = null; };
            canvas.addEventListener("pointerup", lacher);
            canvas.addEventListener("pointercancel", lacher);
        };

        self.effacerZone = function () {
            self.zone([]);
            self.redessiner();
        };

        // ---------- échanges avec le serveur ----------
        self.charger = function () {
            OctoPrint.simpleApiGet(PLUGIN).done(function (r) {
                self.references(r.references || []);
                self.zone(r.zone || []);
                self.seuil(r.seuil);
                self.action(r.action || "pause");
                self.surveillance(r.surveillance || null);
                self.redessiner();
            });
        };

        self.commande = function (nom, donnees) {
            self.occupe(true);
            return OctoPrint.simpleApiCommand(PLUGIN, nom, donnees || {})
                .always(function () { self.occupe(false); })
                .done(function (r) {
                    if (r && r.ok === false && r.erreur) {
                        new PNotify({ title: "BedGuard", text: _.escape(self.texteErreur(r)), type: "error" });
                    }
                })
                .fail(function () {
                    new PNotify({ title: "BedGuard", text: gettext("Action denied or server error."), type: "error" });
                });
        };

        self.prendrePhoto = function () {
            self.commande("snapshot").done(function () { self.horodatage(Date.now()); });
        };

        self.enregistrerZone = function () {
            self.commande("save", { zone: self.zone() }).done(function () {
                new PNotify({ title: "BedGuard", text: gettext("Zone saved."), type: "success" });
            });
        };

        self.enregistrerReglages = function () {
            self.commande("save", { seuil: parseFloat(self.seuil()), action: self.action() }).done(function () {
                new PNotify({ title: "BedGuard", text: gettext("Settings saved."), type: "success" });
            });
        };

        self.ajouterReference = function () {
            self.commande("add_ref", { name: self.nouveauNom() }).done(function (r) {
                if (r && r.ok) {
                    self.nouveauNom("");
                    self.horodatage(Date.now());
                    self.charger();
                }
            });
        };

        self.supprimerReference = function (nom) {
            if (!confirm(babel.format(gettext("Delete reference “%(name)s”?"), { name: nom }))) return;
            self.commande("delete_ref", { name: nom }).done(function () { self.charger(); });
        };

        // ---------- mise en position photo ----------
        var POSITION_PHOTO = ["G90", "G91", "G1 Z5 F600", "G90", "G28 X", "G28 Y", "G1 Y197 F3000", "M400"];
        self.positionPhoto = function () {
            if (!self.peutBouger()) {
                new PNotify({ title: "BedGuard", text: gettext("Unavailable during a print"), type: "error" });
                return;
            }
            OctoPrint.control.sendGcode(POSITION_PHOTO)
                .done(function () {
                    new PNotify({ title: "BedGuard", text: gettext("Bed moving to the photo position (Y197)…"), type: "info", delay: 4000 });
                    // laisse le temps aux mouvements, puis rafraîchit l'aperçu
                    setTimeout(function () { self.prendrePhoto(); }, 8000);
                })
                .fail(function () {
                    new PNotify({ title: "BedGuard", text: gettext("Could not send the commands: is the printer on and connected?"), type: "error" });
                });
        };

        self.tester = function () {
            self.commande("test").done(function (r) {
                self.resultat(r || null);
                self.horodatageTest(Date.now());
            });
        };

        // ---------- fenêtre de notification à droite ----------
        self.onDataUpdaterPluginMessage = function (plugin, data) {
            if (plugin !== PLUGIN || !data) return;
            var ts = data.horodatage || Date.now();
            var titre, type, texte = "";

            if (data.erreur) {
                titre = gettext("BedGuard: error");
                type = "error";
                texte = "<p>" + _.escape(self.texteErreur(data)) + "</p>";
                if (data.agir) {
                    texte += "<p>" + (data.action === "cancel"
                        ? gettext("The print was <strong>cancelled</strong> as a precaution.")
                        : gettext("The print was <strong>paused</strong> as a precaution.")) + "</p>";
                }
            } else {
                var meilleur = _.max(data.scores || [], function (s) { return s.score; });
                var score = meilleur && meilleur.score !== undefined ? meilleur.score : 0;
                if (data.ok) {
                    titre = gettext("BedGuard: bed empty");
                    type = "success";
                    texte = "<p>" + babel.format(
                        gettext("Score <strong>%(score)s</strong> (threshold %(threshold)s) with reference “%(ref)s”."),
                        { score: pourcent(score), threshold: data.seuil, ref: _.escape(data.meilleur) }) + "</p>";
                } else {
                    titre = gettext("BedGuard: bed NOT empty?");
                    type = "error";
                    texte = "<p>" + babel.format(
                        gettext("Best score <strong>%(score)s</strong> &lt; threshold %(threshold)s."),
                        { score: pourcent(score), threshold: data.seuil }) + "</p>";
                    if (data.agir) {
                        texte += "<p>" + (data.action === "cancel"
                            ? gettext("Print <strong>cancelled</strong>.")
                            : gettext("Print <strong>paused</strong>: check the bed, then Resume.")) + "</p>";
                    }
                }
                if ((data.scores || []).length > 1) {
                    texte += "<p style='font-size: 90%;'>" + _.map(data.scores, function (s) {
                        return _.escape(s.nom) + (FRANCAIS ? " : " : ": ") + s.score;
                    }).join(" · ") + "</p>";
                }
                if (data.meilleur) {
                    texte += "<p>" + gettext("Reference:") + "</p><img style='width: 100%;' src='" + self.imageUrl(data.meilleur, ts) + "'>";
                }
                texte += "<p style='margin-top: 6px;'>" + gettext("Tested view:") + "</p><img style='width: 100%;' src='" + self.imageUrl("dernier_test", ts) + "'>";
            }

            new PNotify({
                title: titre,
                text: texte,
                type: type,
                hide: type === "success",
                delay: 15000
            });

            if (!data.erreur) {
                self.resultat(data);
                self.horodatageTest(ts);
            }
            self.chargerSurveillance();
        };

        // l'encart suit l'état de l'imprimante et les réglages (ex. Notify configuré)
        ["PrintStarted", "PrintDone", "PrintFailed", "PrintCancelled", "PrintPaused",
         "PrintResumed", "SettingsUpdated"].forEach(function (evt) {
            self["onEvent" + evt] = function () { self.chargerSurveillance(); };
        });

        // ---------- cycle de vie ----------
        self.onStartupComplete = function () {
            self.installerSouris();
            self.charger();
            $(window).on("resize", self.redessiner);
        };

        self.photoPrise = false;
        self.onAfterTabChange = function (courant) {
            if (courant === TAB) {
                self.charger();
                if (!self.photoPrise) {
                    // première ouverture : photo automatique (silencieuse si droits insuffisants)
                    self.photoPrise = true;
                    OctoPrint.simpleApiCommand(PLUGIN, "snapshot", {}).done(function () {
                        self.horodatage(Date.now());
                    });
                }
                setTimeout(self.redessiner, 100);
            }
        };
    }

    OCTOPRINT_VIEWMODELS.push({
        construct: BedGuardMultiViewModel,
        dependencies: ["printerStateViewModel"],
        elements: ["#tab_plugin_bedguard_multi"]
    });
});
