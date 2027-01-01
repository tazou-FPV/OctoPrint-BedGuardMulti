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

        function quand(ts) {
            var d = new Date(ts), maintenant = new Date();
            var heure = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
            if (d.toDateString() === maintenant.toDateString()) return "aujourd'hui à " + heure;
            return "le " + d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) + " à " + heure;
        }

        self.texteAvant = ko.pureComputed(function () {
            var s = self.surveillance();
            var t = "<strong>BedGuard Multi</strong> vérifie que le plateau est vide au <code>@BEDGUARD</code>, avant la chauffe.";
            if (!s) return t;
            var d = s.dernier;
            if (!d) return t + "<br><span class='muted'>Aucun contrôle enregistré pour l'instant.</span>";
            var origine = d.auto ? "contrôle de l'impression" : "test manuel";
            var ligne;
            if (d.erreur) {
                ligne = "⚠️ Dernier contrôle : <span class='text-error'>erreur</span> (" + _.escape(d.erreur) + ")";
            } else if (d.ok) {
                ligne = "✅ Dernier contrôle : <span class='text-success'>plateau vide</span>, score <strong>" + d.score +
                    " %</strong> (seuil " + d.seuil + ", réf. « " + _.escape(d.ref) + " »)";
            } else {
                ligne = "❌ Dernier contrôle : <span class='text-error'>plateau NON vide ?</span>, score <strong>" + d.score +
                    " %</strong> (seuil " + d.seuil + ")";
            }
            if (d.auto && !d.ok) {
                ligne += d.action === "cancel" ? " → impression annulée" : " → impression mise en pause";
            }
            return t + "<br>" + ligne + "<br><span class='muted'>" + quand(d.horodatage) + " · " + origine + "</span>";
        });

        self.textePendant = ko.pureComputed(function () {
            var s = self.surveillance();
            if (!s) return "…";
            var pz = s.pinozcam || {};
            if (!pz.installe) {
                return "⚪ Aucune surveillance pendant l'impression (PiNozCam n'est pas installé). BedGuard n'agit qu'au départ.";
            }
            if (!pz.actif) return "⚠️ <strong>PiNozCam</strong> est installé mais désactivé : rien ne surveille l'impression.";
            var t;
            if (s.pause) t = "⏸️ Impression en pause. <strong>PiNozCam</strong> reprendra la surveillance à la reprise.";
            else if (s.impression) t = "🟢 <strong>PiNozCam</strong> surveille l'impression en cours (IA sur la caméra).";
            else t = "<strong>PiNozCam</strong> prêt : il surveillera la prochaine impression (IA sur la caméra).";
            var details = [];
            if (pz.action) details.push("en cas de défaut : " + _.escape(pz.action));
            if (pz.delai_min) details.push("démarre " + pz.delai_min + " min après le début");
            if (details.length) t += "<br><span class='muted'>" + details.join(" · ") + "</span>";
            return t;
        });

        self.texteAlertes = ko.pureComputed(function () {
            var s = self.surveillance();
            if (!s) return "…";
            var nt = s.notify || {};
            if (!nt.installe) {
                return "⚪ Pas d'alerte sur le téléphone. Installe <a href='" + URL_NOTIFY +
                    "' target='_blank' rel='noopener'>BedGuard Notify</a> : un seul bot Telegram pour BedGuard, PiNozCam et les pauses.";
            }
            if (!nt.actif) return "⚠️ <strong>BedGuard Notify</strong> est installé mais désactivé.";
            if (nt.token && nt.chat) {
                return "✅ <strong>BedGuard Notify</strong> : alertes Telegram actives (photo + raison + boutons) pour BedGuard, PiNozCam et les pauses.";
            }
            if (nt.token) {
                return "⚠️ <strong>BedGuard Notify</strong> : bot enregistré, mais ta conversation n'est pas encore détectée. " +
                    "Envoie <code>/start</code> au bot puis clique sur « Détecter » dans ses réglages.";
            }
            return "⚠️ <strong>BedGuard Notify</strong> installé mais pas configuré : colle le token du bot dans ses réglages.";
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
                        new PNotify({ title: "BedGuard", text: r.erreur, type: "error" });
                    }
                })
                .fail(function () {
                    new PNotify({ title: "BedGuard", text: "Action refusée ou erreur serveur.", type: "error" });
                });
        };

        self.prendrePhoto = function () {
            self.commande("snapshot").done(function () { self.horodatage(Date.now()); });
        };

        self.enregistrerZone = function () {
            self.commande("save", { zone: self.zone() }).done(function () {
                new PNotify({ title: "BedGuard", text: "Zone enregistrée.", type: "success" });
            });
        };

        self.enregistrerReglages = function () {
            self.commande("save", { seuil: parseFloat(self.seuil()), action: self.action() }).done(function () {
                new PNotify({ title: "BedGuard", text: "Réglages enregistrés.", type: "success" });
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
            if (!confirm("Supprimer la référence « " + nom + " » ?")) return;
            self.commande("delete_ref", { name: nom }).done(function () { self.charger(); });
        };

        // ---------- mise en position photo ----------
        var POSITION_PHOTO = ["G90", "G91", "G1 Z5 F600", "G90", "G28 X", "G28 Y", "G1 Y197 F3000", "M400"];
        self.positionPhoto = function () {
            if (!self.peutBouger()) {
                new PNotify({ title: "BedGuard", text: "Indisponible pendant une impression.", type: "error" });
                return;
            }
            OctoPrint.control.sendGcode(POSITION_PHOTO)
                .done(function () {
                    new PNotify({ title: "BedGuard", text: "Plateau en route vers la position photo (Y197)…", type: "info", delay: 4000 });
                    // laisse le temps aux mouvements, puis rafraîchit l'aperçu
                    setTimeout(function () { self.prendrePhoto(); }, 8000);
                })
                .fail(function () {
                    new PNotify({ title: "BedGuard", text: "Impossible d'envoyer les commandes : imprimante allumée et connectée ?", type: "error" });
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
                titre = "BedGuard : erreur";
                type = "error";
                texte = "<p>" + _.escape(data.erreur) + "</p>";
                if (data.agir) {
                    texte += "<p>L'impression a été mise " +
                        (data.action === "cancel" ? "<strong>annulée</strong>" : "en <strong>pause</strong>") +
                        " par sécurité.</p>";
                }
            } else {
                var meilleur = _.max(data.scores || [], function (s) { return s.score; });
                var score = meilleur && meilleur.score !== undefined ? meilleur.score : 0;
                if (data.ok) {
                    titre = "BedGuard : plateau vide";
                    type = "success";
                    texte = "<p>Score <strong>" + score + " %</strong> (seuil " + data.seuil +
                        ") avec la référence « " + _.escape(data.meilleur) + " ».</p>";
                } else {
                    titre = "BedGuard : plateau NON vide ?";
                    type = "error";
                    texte = "<p>Meilleur score <strong>" + score + " %</strong> &lt; seuil " + data.seuil + ".</p>";
                    if (data.agir) {
                        texte += data.action === "cancel"
                            ? "<p>Impression <strong>annulée</strong>.</p>"
                            : "<p>Impression en <strong>pause</strong> : vérifie le plateau puis Reprendre.</p>";
                    }
                }
                if ((data.scores || []).length > 1) {
                    texte += "<p style='font-size: 90%;'>" + _.map(data.scores, function (s) {
                        return _.escape(s.nom) + " : " + s.score;
                    }).join(" · ") + "</p>";
                }
                if (data.meilleur) {
                    texte += "<p>Référence :</p><img style='width: 100%;' src='" + self.imageUrl(data.meilleur, ts) + "'>";
                }
                texte += "<p style='margin-top: 6px;'>Vue testée :</p><img style='width: 100%;' src='" + self.imageUrl("dernier_test", ts) + "'>";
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
