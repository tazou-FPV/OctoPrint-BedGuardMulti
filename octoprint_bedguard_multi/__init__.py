# -*- coding: utf-8 -*-
"""
BedGuard Multi - vérifie que le plateau est vide avant une impression.

- compare la photo de la caméra à PLUSIEURS références (ex. lumière allumée / éteinte)
- normalise luminosité et contraste dans la zone analysée avant de comparer
- onglet de gestion : zone à la souris, références, seuil, action, test

Commandes G-code / Terminal :
  @BEDGUARD [seuil]     vérifie le plateau (pause ou annulation si non vide)
  @BEDGUARD_TEST        affiche les scores sans agir
  @BEDGUARD_REF [nom]   enregistre la vue actuelle comme référence (plateau vide)
  @BEDGUARD_LIST        liste les références
"""

import glob
import json
import os
import threading
import time
import urllib.request

import flask
import octoprint.plugin
from octoprint.access.permissions import Permissions


# ---------------------------------------------------------------------------
# Comparaison d'images
# ---------------------------------------------------------------------------

class ErreurBedGuard(Exception):
    """Erreur du plugin : texte pour le journal + code traduit par l'interface (JS)."""

    def __init__(self, texte, code, **params):
        super().__init__(texte)
        self.code = code
        self.params = params


def details_erreur(erreur):
    """Champs décrivant une erreur ; sans code, l'interface affiche le texte brut."""
    d = dict(erreur=str(erreur))
    if isinstance(erreur, ErreurBedGuard):
        d.update(erreur_code=erreur.code, erreur_params=erreur.params)
    return d


def _cv():
    import cv2
    import numpy as np
    return cv2, np


def masque_zone(forme, zone):
    cv2, np = _cv()
    masque = np.zeros(forme[:2], dtype=np.uint8)
    if zone and len(zone) >= 3:
        cv2.fillPoly(masque, [np.array(zone, dtype=np.int32)], 255)
    else:
        masque[:] = 255
    return masque


def preparer(image, masque, flou):
    """Niveaux de gris, lissage, normalisation (moyenne 0, écart type 1) dans la zone."""
    cv2, np = _cv()
    gris = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    if flou and flou > 1:
        k = int(flou) | 1
        gris = cv2.GaussianBlur(gris, (k, k), 0)
    valeurs = gris[masque > 0].astype(np.float32)
    ecart = max(float(valeurs.std()), 1e-3)
    return (valeurs - float(valeurs.mean())) / ecart


ECHELLE_LOCALE = 60.0   # écart moyen (niveaux de gris) qui ramène le score local à 0


def score_local(image_ref, image_test, masque):
    """Cherche le pire petit carré de la zone.

    La photo de test est d'abord recalée en luminosité/contraste sur la référence
    (gain + décalage), puis on calcule l'écart moyen dans une fenêtre glissante
    (~4 % de la largeur). Un petit objet ne se « dilue » plus dans toute la zone.
    Renvoie (score 0-100, (x, y, côté) du pire carré).
    """
    cv2, np = _cv()
    largeur = image_ref.shape[1]
    sigma = max(1.0, largeur * 0.0025)
    fen = max(9, int(largeur * 0.04))
    r = cv2.GaussianBlur(cv2.cvtColor(image_ref, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), sigma)
    t = cv2.GaussianBlur(cv2.cvtColor(image_test, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), sigma)
    dedans = masque > 0
    a = r[dedans]
    b = t[dedans]
    va = float(a.var())
    gain = float(((a - a.mean()) * (b - b.mean())).mean()) / va if va > 1e-6 else 1.0
    decal = float(b.mean()) - gain * float(a.mean())
    m = dedans.astype(np.float32)
    ecart = np.abs(t - (gain * r + decal)) * m
    somme = cv2.boxFilter(ecart, -1, (fen, fen), normalize=False)
    poids = cv2.boxFilter(m, -1, (fen, fen), normalize=False)
    local = np.where(poids > 0.6 * fen * fen, somme / np.maximum(poids, 1.0), 0.0)
    y, x = np.unravel_index(int(np.argmax(local)), local.shape)
    pire = float(local[y, x])
    return max(0.0, 100.0 * (1.0 - pire / ECHELLE_LOCALE)), (int(x), int(y), fen)


def score_similarite(image_ref, image_test, zone, flou=5, details=False):
    """Score 0-100 = le plus mauvais de :
    - la corrélation globale normalisée (forme générale de la zone, insensible à la lumière)
    - le score local (pire petit carré : détecte les petits objets)
    """
    cv2, np = _cv()
    if image_ref.shape != image_test.shape:
        image_test = cv2.resize(image_test, (image_ref.shape[1], image_ref.shape[0]))
    masque = masque_zone(image_ref.shape, zone)
    if not masque.any():
        raise ErreurBedGuard("zone vide ou hors de l'image", "zone")
    a = preparer(image_ref, masque, flou)
    b = preparer(image_test, masque, flou)
    s_global = max(0.0, float(np.mean(a * b))) * 100.0
    s_local, pire = score_local(image_ref, image_test, masque)
    score = min(s_global, s_local)
    if details:
        return score, dict(global_=s_global, local=s_local, pire=pire)
    return score


def nom_propre(nom, defaut="ref"):
    nom = "".join(c for c in (nom or "") if c.isalnum() or c in "-_")
    return nom or defaut


# ---------------------------------------------------------------------------
# Plugin
# ---------------------------------------------------------------------------

class BedGuardMultiPlugin(octoprint.plugin.StartupPlugin,
                          octoprint.plugin.SettingsPlugin,
                          octoprint.plugin.TemplatePlugin,
                          octoprint.plugin.AssetPlugin,
                          octoprint.plugin.SimpleApiPlugin,
                          octoprint.plugin.BlueprintPlugin):

    # -- réglages ------------------------------------------------------------

    def get_settings_defaults(self):
        return dict(
            snapshot_url="http://127.0.0.1:8080/?action=snapshot",
            zone=[[525, 346], [683, 136], [1010, 158], [935, 416]],
            seuil=80.0,
            flou=5,
            action="pause",          # "pause" ou "cancel"
            migre=False,
        )

    def on_after_startup(self):
        self._migrer_depuis_bedcheck()
        os.makedirs(self._dossier_refs(), exist_ok=True)
        self._logger.info("BedGuard Multi prêt, références dans %s", self._dossier_refs())

    def _migrer_depuis_bedcheck(self):
        """Reprend automatiquement les références et réglages de l'ancien « BedCheck Multi »."""
        import shutil
        try:
            ancien = os.path.join(os.path.dirname(self.get_plugin_data_folder()), "bedcheck_multi")
            anciennes_refs = os.path.join(ancien, "references")
            if os.path.isdir(anciennes_refs) and not os.path.isdir(self._dossier_refs()):
                shutil.copytree(anciennes_refs, self._dossier_refs())
                self._logger.info("Références reprises depuis BedCheck Multi (%s)", anciennes_refs)
            anciens_reglages = self._settings.global_get(["plugins", "bedcheck_multi"]) or {}
            if anciens_reglages and not self._settings.get_boolean(["migre"]):
                for cle in ("zone", "seuil", "action", "snapshot_url", "flou"):
                    if cle in anciens_reglages:
                        self._settings.set([cle], anciens_reglages[cle])
                self._settings.set_boolean(["migre"], True)
                self._settings.save()
                self._logger.info("Réglages repris depuis BedCheck Multi")
        except Exception as erreur:
            self._logger.warning("Migration depuis BedCheck Multi impossible : %s", erreur)

    # -- interface -----------------------------------------------------------

    def get_template_configs(self):
        return [dict(type="tab", name="BedGuard", custom_bindings=True)]

    def get_assets(self):
        return dict(js=["js/bedguard_multi.js"])

    def is_template_autoescaped(self):
        return True

    def is_api_protected(self):
        return True

    # -- utilitaires ---------------------------------------------------------

    def _dossier_refs(self):
        return os.path.join(self.get_plugin_data_folder(), "references")

    def _references(self):
        return sorted(glob.glob(os.path.join(self._dossier_refs(), "*.jpg")))

    def _zone(self):
        return [tuple(int(v) for v in p) for p in (self._settings.get(["zone"]) or [])]

    def _ecrire(self, texte):
        self._logger.info(texte)
        try:
            self._printer.log_lines("BedGuard: " + texte)
        except Exception:
            pass

    def _photo(self):
        cv2, np = _cv()
        url = self._settings.get(["snapshot_url"])
        with urllib.request.urlopen(url, timeout=10) as reponse:
            donnees = np.frombuffer(reponse.read(), dtype=np.uint8)
        image = cv2.imdecode(donnees, cv2.IMREAD_COLOR)
        if image is None:
            raise ErreurBedGuard("photo illisible depuis " + url, "photo", url=url)
        return image

    def _analyser(self):
        """Prend une photo et calcule le score contre chaque référence."""
        cv2, np = _cv()
        image = self._photo()
        zone = self._zone()
        flou = self._settings.get_int(["flou"]) or 0
        scores = []
        meilleur = None
        for chemin in self._references():
            ref = cv2.imread(chemin)
            if ref is not None:
                score, det = score_similarite(ref, image, zone, flou, details=True)
                s = dict(nom=os.path.basename(chemin)[:-4], score=round(score, 1),
                         global_=round(det["global_"], 1), local=round(det["local"], 1))
                scores.append(s)
                if meilleur is None or score > meilleur[0]:
                    meilleur = (score, det["pire"], ref.shape)
        # image annotée : zone en vert, endroit le plus différent en rouge
        annotee = image.copy()
        if meilleur is not None:
            if annotee.shape != meilleur[2]:
                annotee = cv2.resize(annotee, (meilleur[2][1], meilleur[2][0]))
            if zone and len(zone) >= 3:
                cv2.polylines(annotee, [np.array(zone, dtype=np.int32)], True, (0, 200, 0), 2)
            x, y, fen = meilleur[1]
            d = fen // 2
            cv2.rectangle(annotee, (x - d, y - d), (x + d, y + d), (0, 0, 255), 3)
        cv2.imwrite(os.path.join(self.get_plugin_data_folder(), "dernier_test.jpg"), annotee)
        return scores

    def _agir(self):
        if self._settings.get(["action"]) == "cancel":
            self._printer.cancel_print()
            self._ecrire("impression ANNULÉE : plateau non vide ?")
        else:
            self._printer.pause_print()
            self._ecrire("impression en PAUSE : vérifie le plateau puis Reprendre.")

    def _notifier(self, donnees, agir):
        """Envoie le résultat à l'interface pour afficher la fenêtre à droite."""
        try:
            message = dict(donnees)
            message["agir"] = agir
            message["action"] = self._settings.get(["action"])
            message["horodatage"] = int(time.time() * 1000)
            self._plugin_manager.send_plugin_message(self._identifier, message)
        except Exception:
            self._logger.exception("BedGuard Multi : notification impossible")

    def _verifier(self, seuil, agir, notifier=True):
        resultat = self._verifier_interne(seuil, agir)
        if resultat is not None:
            self._memoriser(resultat, agir)
        if notifier and resultat is not None:
            self._notifier(resultat, agir)
        return resultat

    def _verifier_interne(self, seuil, agir):
        try:
            if not self._references():
                self._ecrire("aucune référence ! Ajoute-en une depuis l'onglet BedGuard.")
                if agir:
                    self._agir()
                return details_erreur(ErreurBedGuard("aucune référence enregistrée", "aucune_reference"))
            scores = self._analyser()
            meilleur = max(scores, key=lambda s: s["score"])
            detail = ", ".join("%s=%.1f" % (s["nom"], s["score"]) for s in scores)
            ok = meilleur["score"] >= seuil
            if ok:
                self._ecrire("plateau OK (%.1f >= %.1f avec %s) [%s]"
                             % (meilleur["score"], seuil, meilleur["nom"], detail))
            else:
                self._ecrire("PLATEAU NON VIDE ? meilleur %.1f < %.1f [%s]"
                             % (meilleur["score"], seuil, detail))
                if agir:
                    self._agir()
            return dict(ok=ok, seuil=seuil, scores=scores, meilleur=meilleur["nom"])
        except Exception as erreur:
            self._logger.exception("BedGuard Multi : erreur")
            self._ecrire("ERREUR : %s" % erreur)
            if agir:
                self._agir()
            return details_erreur(erreur)

    # -- encart « Surveillance » ----------------------------------------------

    def _fichier_dernier(self):
        return os.path.join(self.get_plugin_data_folder(), "dernier_controle.json")

    def _memoriser(self, resultat, agir):
        """Garde le résultat du dernier contrôle (affiché dans l'encart Surveillance)."""
        try:
            if resultat.get("erreur"):
                d = dict(resultat, ok=False)
            else:
                meilleur = max(resultat["scores"], key=lambda s: s["score"])
                d = dict(ok=bool(resultat["ok"]), score=meilleur["score"],
                         seuil=resultat["seuil"], ref=resultat["meilleur"])
            d["auto"] = bool(agir)
            d["action"] = self._settings.get(["action"])
            d["horodatage"] = int(time.time() * 1000)
            with open(self._fichier_dernier(), "w", encoding="utf-8") as f:
                json.dump(d, f, ensure_ascii=False)
        except Exception:
            self._logger.exception("BedGuard Multi : mémorisation du dernier contrôle impossible")

    def _dernier_controle(self):
        try:
            with open(self._fichier_dernier(), encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return None

    def _plugin(self, cle=None, motif=None):
        """Cherche un plugin installé (par identifiant exact ou morceau de nom)."""
        try:
            for k, info in self._plugin_manager.plugins.items():
                nom = (getattr(info, "name", "") or "").lower()
                if (cle and k == cle) or (motif and (motif in k.lower() or motif in nom)):
                    return k, info
        except Exception:
            pass
        return None, None

    def _surveillance(self):
        etat = dict(
            impression=bool(self._printer.is_printing()),
            pause=bool(self._printer.is_paused()),
            dernier=self._dernier_controle(),
        )

        # PiNozCam : surveillance IA pendant l'impression
        cle, info = self._plugin(motif="nozcam")
        pz = dict(installe=info is not None)
        if info is not None:
            pz["actif"] = bool(getattr(info, "enabled", True))
            pz["version"] = getattr(info, "version", None)
            reglages = self._settings.global_get(["plugins", cle]) or {}
            action = reglages.get("action")
            if action is not None:
                pz["action"] = {1: "pause"}.get(action, "réglage n°%s" % action)
                pz["action_num"] = action    # libellé traduit dans l'interface
            delai = reglages.get("aiStartDelay")
            if delai:
                try:
                    pz["delai_min"] = int(round(int(delai) / 60.0))
                except (TypeError, ValueError):
                    pass
        etat["pinozcam"] = pz

        # BedGuard Notify : alertes Telegram (jamais le token lui-même)
        cle, info = self._plugin(cle="bedguard_notify")
        nt = dict(installe=info is not None)
        if info is not None:
            nt["actif"] = bool(getattr(info, "enabled", True))
            nt["version"] = getattr(info, "version", None)
            reglages = self._settings.global_get(["plugins", "bedguard_notify"]) or {}
            nt["token"] = bool(reglages.get("token"))
            nt["chat"] = bool(reglages.get("chat_id"))
        etat["notify"] = nt
        return etat

    def _ajouter_reference(self, nom):
        cv2, _ = _cv()
        image = self._photo()
        nom = nom_propre(nom, time.strftime("ref_%Y%m%d_%H%M%S"))
        cv2.imwrite(os.path.join(self._dossier_refs(), nom + ".jpg"), image)
        self._ecrire("référence enregistrée : %s (%d au total)" % (nom, len(self._references())))
        return nom

    # -- API pour l'onglet -----------------------------------------------------

    def get_api_commands(self):
        return dict(test=[], snapshot=[], add_ref=[], delete_ref=["name"], save=[])

    def on_api_get(self, request):
        if not Permissions.STATUS.can():
            flask.abort(403)
        return flask.jsonify(
            references=[os.path.basename(r)[:-4] for r in self._references()],
            zone=self._settings.get(["zone"]),
            seuil=self._settings.get_float(["seuil"]),
            action=self._settings.get(["action"]),
            snapshot_url=self._settings.get(["snapshot_url"]),
            surveillance=self._surveillance(),
        )

    def on_api_command(self, command, data):
        if command == "test":
            if not Permissions.STATUS.can():
                flask.abort(403)
            return flask.jsonify(self._verifier(self._settings.get_float(["seuil"]), agir=False,
                                                notifier=True))

        if not Permissions.SETTINGS.can():
            flask.abort(403)

        try:
            if command == "snapshot":
                cv2, _ = _cv()
                image = self._photo()
                cv2.imwrite(os.path.join(self.get_plugin_data_folder(), "apercu.jpg"), image)
                return flask.jsonify(ok=True, largeur=image.shape[1], hauteur=image.shape[0])

            if command == "add_ref":
                return flask.jsonify(ok=True, nom=self._ajouter_reference(data.get("name")))

            if command == "delete_ref":
                chemin = os.path.join(self._dossier_refs(), nom_propre(data.get("name")) + ".jpg")
                if os.path.isfile(chemin):
                    os.remove(chemin)
                return flask.jsonify(ok=True)

            if command == "save":
                if "zone" in data:
                    zone = [[int(p[0]), int(p[1])] for p in data["zone"]]
                    if len(zone) >= 3:
                        self._settings.set(["zone"], zone)
                if "seuil" in data:
                    self._settings.set_float(["seuil"], min(100.0, max(0.0, float(data["seuil"]))))
                if data.get("action") in ("pause", "cancel"):
                    self._settings.set(["action"], data["action"])
                if data.get("snapshot_url"):
                    self._settings.set(["snapshot_url"], str(data["snapshot_url"]))
                self._settings.save()
                return flask.jsonify(ok=True)
        except Exception as erreur:
            self._logger.exception("BedGuard Multi : erreur API")
            return flask.jsonify(ok=False, **details_erreur(erreur))

    # -- images (références, aperçu, dernier test) ---------------------------

    @octoprint.plugin.BlueprintPlugin.route("/image/<string:nom>", methods=["GET"])
    def image(self, nom):
        if not Permissions.STATUS.can():
            flask.abort(403)
        nom = nom_propre(nom)
        if nom in ("apercu", "dernier_test"):
            dossier = self.get_plugin_data_folder()
        else:
            dossier = self._dossier_refs()
        chemin = os.path.join(dossier, nom + ".jpg")
        if not os.path.isfile(chemin):
            flask.abort(404)
        return flask.send_file(chemin, mimetype="image/jpeg", max_age=0)

    def is_blueprint_csrf_protected(self):
        return True

    # -- mises à jour (Software Update, via les releases GitHub) ----------------

    def get_update_information(self, *args, **kwargs):
        return {
            "bedguard_multi": dict(
                displayName="BedGuard Multi",
                displayVersion=self._plugin_version,
                type="github_release",
                user="tazou-FPV",
                repo="OctoPrint-BedGuardMulti",
                current=self._plugin_version,
                pip="https://github.com/tazou-FPV/OctoPrint-BedGuardMulti/archive/{target_version}.zip",
            )
        }

    # -- commandes @ ------------------------------------------------------------

    def hook_atcommand(self, comm, phase, command, parameters, tags=None, *args, **kwargs):
        commande = command.upper()
        params = (parameters or "").strip()
        # compatibilité : anciennes commandes @BEDCHECK… de BedCheck Multi
        if commande.startswith("BEDCHECK"):
            self._logger.warning("@%s est obsolète, utilise @%s", commande, "BEDGUARD" + commande[8:])
            commande = "BEDGUARD" + commande[8:]

        if commande == "BEDGUARD":
            try:
                seuil = float(params) if params else self._settings.get_float(["seuil"])
            except ValueError:
                seuil = self._settings.get_float(["seuil"])
            # bloque l'envoi des lignes suivantes (la chauffe) pendant l'analyse
            try:
                with self._printer.job_on_hold():
                    self._verifier(seuil, agir=True)
            except Exception:
                self._verifier(seuil, agir=True)

        elif commande == "BEDGUARD_TEST":
            threading.Thread(target=self._verifier,
                             args=(self._settings.get_float(["seuil"]), False),
                             daemon=True).start()

        elif commande == "BEDGUARD_REF":
            def ajout():
                try:
                    self._ajouter_reference(params)
                except Exception as erreur:
                    self._ecrire("ERREUR enregistrement : %s" % erreur)
            threading.Thread(target=ajout, daemon=True).start()

        elif commande == "BEDGUARD_LIST":
            refs = [os.path.basename(r)[:-4] for r in self._references()]
            self._ecrire("%d référence(s) : %s" % (len(refs), ", ".join(refs) or "aucune"))


__plugin_name__ = "BedGuard Multi"
__plugin_version__ = "3.2.0"
__plugin_author__ = "Tazou"
__plugin_url__ = "https://github.com/tazou-FPV/OctoPrint-BedGuardMulti"
__plugin_license__ = "AGPL-3.0-or-later"
__plugin_description__ = "La sentinelle de votre plateau : vérifie qu'il est vide avant chaque impression (plusieurs références, tolérant à la lumière)."
__plugin_pythoncompat__ = ">=3,<4"


def __plugin_load__():
    global __plugin_implementation__, __plugin_hooks__
    __plugin_implementation__ = BedGuardMultiPlugin()
    __plugin_hooks__ = {
        "octoprint.comm.protocol.atcommand.queuing": __plugin_implementation__.hook_atcommand,
        "octoprint.plugin.softwareupdate.check_config": __plugin_implementation__.get_update_information,
    }
