window.QuipuDrive = (() => {
  // ⚠️ REEMPLAZÁ ESTE TEXTO POR TU CLIENT ID DE GOOGLE CLOUD:
  const CLIENT_ID = '653768514640-c9stv6t0rap0i07tmo949armgeuu87i2.apps.googleusercontent.com';
  const SCOPES = 'https://www.googleapis.com/auth/drive.file';
  const ROOT_FOLDER_NAME = 'Quipu_Estudio_Sync';
  const FOLDERS_FILE = 'quipu_folders.json';

  let tokenClient = null;
  let accessToken = null;
  let avisarCambioDeSesion = null;

  function init(onAuthChange) {
    avisarCambioDeSesion = onAuthChange;
    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      setTimeout(() => init(onAuthChange), 400);
      return;
    }

    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      callback: (tokenResponse) => {
        if (tokenResponse && tokenResponse.access_token) {
          accessToken = tokenResponse.access_token;
          if (onAuthChange) onAuthChange(true);
        }
      }
    });
  }

  function signIn() {
    if (!tokenClient) {
      alert('Cargando servicios de Google, intentá de nuevo en un segundo.');
      return;
    }
    tokenClient.requestAccessToken({ prompt: 'consent' });
  }

  function isConnected() {
    return Boolean(accessToken);
  }

  async function driveFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {}, {
      Authorization: `Bearer ${accessToken}`
    });
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
      // El permiso de Google dura una hora: hay que volver a conectar
      accessToken = null;
      if (avisarCambioDeSesion) avisarCambioDeSesion(false);
      throw new Error('La sesión de Google venció. Volvé a conectar Drive.');
    }
    if (!res.ok) throw new Error('Error en Google Drive API: ' + res.status);
    return res;
  }

  // Busca o crea la carpeta principal "Quipu_Estudio_Sync" en el Drive del usuario
  async function getOrCreateAppFolder() {
    const q = encodeURIComponent(`name='${ROOT_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime&fields=files(id,name)`);
    const data = await res.json();

    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }

    const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: ROOT_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    const created = await createRes.json();
    return created.id;
  }

  // Convierte Uint8Array a Base64 de a pedazos (más rápido con PDFs grandes)
  function uint8ToBase64(bytes) {
    let binary = '';
    const paso = 0x8000;
    for (let i = 0; i < bytes.length; i += paso) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + paso));
    }
    return btoa(binary);
  }

  function base64ToUint8(base64) {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  // Pasa la fecha "24/11/2026, 14:43:05" (o una fecha ISO) a milisegundos para poder comparar
  function fechaEnMs(texto) {
    if (!texto) return 0;
    const m = String(texto).match(/(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
    }
    const iso = Date.parse(texto);
    return isNaN(iso) ? 0 : iso;
  }

  // ==========================================
  // JUNTAR RESALTADOS Y POST-ITS DE DOS VERSIONES DEL MISMO PDF
  // ==========================================
  // Cada trazo u objeto tiene una "clave": su id, o (en los trazos viejos sin id) una huella de su contenido
  function claveDeAnotacion(item) {
    if (item && item.id) return 'id:' + item.id;
    const texto = JSON.stringify(item);
    let huella = 5381;
    for (let i = 0; i < texto.length; i++) {
      huella = ((huella << 5) + huella + texto.charCodeAt(i)) | 0;
    }
    return 'h:' + huella + ':' + texto.length;
  }

  // Suma las anotaciones de las dos versiones, página por página.
  // Lo que se borró a propósito en cualquiera de las dos (lista "borrados") no vuelve.
  // Si un post-it existe en las dos, queda el de la versión más nueva (por si se editó su texto).
  function fusionarAnotaciones(anotacionesA, anotacionesB, bEsLaMasNueva = true) {
    const vieja = (bEsLaMasNueva ? anotacionesA : anotacionesB) || {};
    const nueva = (bEsLaMasNueva ? anotacionesB : anotacionesA) || {};
    const resultado = {};
    const paginas = new Set([...Object.keys(vieja), ...Object.keys(nueva)]);

    paginas.forEach((pagina) => {
      const pv = vieja[pagina] || {};
      const pn = nueva[pagina] || {};
      const borrados = new Set([...(pv.borrados || []), ...(pn.borrados || [])]);

      const juntar = (listaVieja = [], listaNueva = []) => {
        const porClave = new Map();
        listaVieja.forEach((item) => porClave.set(claveDeAnotacion(item), item));
        listaNueva.forEach((item) => porClave.set(claveDeAnotacion(item), item));
        return [...porClave.entries()]
          .filter(([clave]) => !borrados.has(clave))
          .map(([, item]) => item);
      };

      resultado[pagina] = {
        strokes: juntar(pv.strokes, pn.strokes),
        objects: juntar(pv.objects, pn.objects),
        borrados: [...borrados]
      };
    });
    return resultado;
  }

  // "Firma" de las anotaciones: sirve para saber si dos versiones tienen lo mismo, sin importar el orden
  function firmaDeAnotaciones(anotaciones) {
    const partes = [];
    Object.keys(anotaciones || {}).forEach((pagina) => {
      const pg = anotaciones[pagina] || {};
      (pg.strokes || []).forEach((t) => partes.push(pagina + '|t|' + claveDeAnotacion(t)));
      (pg.objects || []).forEach((o) => partes.push(pagina + '|o|' + JSON.stringify(o)));
      (pg.borrados || []).forEach((c) => partes.push(pagina + '|b|' + c));
    });
    return partes.sort().join('\n');
  }

  // Junta la versión de este equipo con la de Drive y guarda el resultado donde haga falta
  async function fusionarYGuardar(appFolderId, local, remoto, remoteFileId) {
    const remotoEsMasNuevo = fechaEnMs(remoto.updatedAt) > fechaEnMs(local.updatedAt);
    const base = remotoEsMasNuevo
      ? { ...remoto, pdfBytes: base64ToUint8(remoto.pdfBase64) }
      : local;
    const anotaciones = fusionarAnotaciones(local.annotations, remoto.annotations, remotoEsMasNuevo);
    const firma = firmaDeAnotaciones(anotaciones);
    const sumoAlgo = firma !== firmaDeAnotaciones(base.annotations);

    const juntado = {
      id: local.id,
      folderId: base.folderId || 'root',
      fileName: base.fileName,
      pdfBytes: base.pdfBytes,
      annotations: anotaciones,
      currentPage: base.currentPage || 1,
      // Si al juntar se sumó algo de la otra versión, es una versión nueva: lleva fecha de ahora,
      // así el otro equipo se entera y la baja en su próxima sincronización
      updatedAt: sumoAlgo ? new Date().toLocaleString('es-AR') : base.updatedAt
    };

    await window.QuipuStorage.saveDocumentToFolder(juntado);
    await subirDocumento(appFolderId, juntado, remoteFileId);
  }

  // Sube un documento: actualiza el archivo si ya existe en Drive, o lo crea
  async function subirDocumento(appFolderId, doc, remoteFileId) {
    const serialized = JSON.stringify({
      id: doc.id,
      folderId: doc.folderId,
      fileName: doc.fileName,
      pdfBase64: uint8ToBase64(new Uint8Array(doc.pdfBytes)),
      annotations: doc.annotations,
      currentPage: doc.currentPage,
      updatedAt: doc.updatedAt
    });
    // La fecha va también como "etiqueta" del archivo, así se compara sin descargarlo
    const metadata = { appProperties: { actualizado: String(fechaEnMs(doc.updatedAt)) } };

    if (remoteFileId) {
      return uploadMultipartFile(null, null, 'application/json', serialized, metadata, remoteFileId);
    }
    return uploadMultipartFile(appFolderId, `${doc.id}.quipu.json`, 'application/json', serialized, metadata);
  }

  async function bajarDocumento(remoteFileId) {
    const dlRes = await driveFetch(`https://www.googleapis.com/drive/v3/files/${remoteFileId}?alt=media`);
    const remoteDoc = await dlRes.json();
    await window.QuipuStorage.saveDocumentToFolder({
      id: remoteDoc.id,
      folderId: remoteDoc.folderId || 'root',
      fileName: remoteDoc.fileName,
      pdfBytes: base64ToUint8(remoteDoc.pdfBase64),
      annotations: remoteDoc.annotations || {},
      currentPage: remoteDoc.currentPage || 1,
      updatedAt: remoteDoc.updatedAt
    });
    return remoteDoc;
  }
  // Acceso directo a la base del equipo, por si este equipo todavía tiene
  // guardado un almacenamiento.js viejo (sin getAllDocuments ni saveFolderRecord)
  function abrirBase() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('QuipuDB_v3');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function todosLosDocumentos() {
    if (typeof window.QuipuStorage.getAllDocuments === 'function') {
      return window.QuipuStorage.getAllDocuments();
    }
    const db = await abrirBase();
    return new Promise((resolve) => {
      const req = db.transaction('documents', 'readonly').objectStore('documents').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  }

  async function guardarCarpetaConSuId(folder) {
    if (typeof window.QuipuStorage.saveFolderRecord === 'function') {
      return window.QuipuStorage.saveFolderRecord(folder);
    }
    const db = await abrirBase();
    return new Promise((resolve, reject) => {
      const req = db.transaction('folders', 'readwrite').objectStore('folders').put({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId || 'root',
        createdAt: folder.createdAt || new Date().toLocaleDateString('es-AR')
      });
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }
  // Sincronización en las dos direcciones (Carpetas + PDFs + Post-its y Subrayados)
  async function syncAll() {
    if (!accessToken) throw new Error('No conectado a Google Drive');
    if (window.runQuipuTrafficLight) window.runQuipuTrafficLight(350);

    const appFolderId = await getOrCreateAppFolder();

    // 1. CARPETAS: primero leer las de Drive (antes se pisaban con las de este equipo)
    const qFolders = encodeURIComponent(`name='${FOLDERS_FILE}' and '${appFolderId}' in parents and trashed=false`);
    const resFolders = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${qFolders}&fields=files(id)`);
    const foldersFile = ((await resFolders.json()).files || [])[0];
    let remoteFolders = [];
    if (foldersFile) {
      const contenido = await driveFetch(`https://www.googleapis.com/drive/v3/files/${foldersFile.id}?alt=media`);
      remoteFolders = await contenido.json();
    }

    // 2. Juntar carpetas: las que faltan acá se crean CON EL MISMO ID que en Drive,
    //    así los apuntes que viven adentro aparecen en su lugar
    let localFolders = await window.QuipuStorage.getAllFolders();
    const localDocs = await todosLosDocumentos();
    const idsRemotos = new Set(remoteFolders.map((f) => f.id));

    // Limpia carpetas repetidas que dejó la versión anterior: vacías, con el mismo
    // nombre que una de Drive pero con otro ID
    for (const lf of localFolders) {
      if (idsRemotos.has(lf.id)) continue;
      const gemela = remoteFolders.find((rf) => rf.name === lf.name);
      const tieneDocs = localDocs.some((d) => d.folderId === lf.id);
      const tieneHijas = localFolders.some((f) => f.parentId === lf.id);
      if (gemela && !tieneDocs && !tieneHijas) {
        await window.QuipuStorage.deleteFolder(lf.id);
      }
    }
    localFolders = await window.QuipuStorage.getAllFolders();
    const idsLocales = new Set(localFolders.map((f) => f.id));

    for (const rf of remoteFolders) {
      if (!idsLocales.has(rf.id)) {
          await guardarCarpetaConSuId(rf);
      }
    }

    // 3. Subir la lista completa (las de Drive + las nuevas de este equipo)
    const todasLasCarpetas = await window.QuipuStorage.getAllFolders();
    const foldersPayload = JSON.stringify(todasLasCarpetas);
    if (foldersFile) {
      await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${foldersFile.id}?uploadType=media`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: foldersPayload
      });
    } else {
      await uploadMultipartFile(appFolderId, FOLDERS_FILE, 'application/json', foldersPayload);
    }

    // 4. DOCUMENTOS: comparar fechas y quedarse con la versión más nueva de cada uno
    const qRemote = encodeURIComponent(`'${appFolderId}' in parents and trashed=false`);
    const resRemote = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${qRemote}&fields=files(id,name,appProperties)&pageSize=1000`);
    const remoteDocs = ((await resRemote.json()).files || []).filter((f) => f.name.endsWith('.quipu.json'));
    const localPorId = new Map(localDocs.map((d) => [d.id, d]));
    const vistos = new Set();

    for (const rFile of remoteDocs) {
      const docId = rFile.name.replace('.quipu.json', '');
      vistos.add(docId);
      const local = localPorId.get(docId);

      if (!local) {
        // Está en Drive y no en este equipo: se baja
        await bajarDocumento(rFile.id);
        continue;
      }

      const msLocal = fechaEnMs(local.updatedAt);
      const etiqueta = rFile.appProperties && rFile.appProperties.actualizado;

      // Misma fecha en los dos lados: ya está al día, no se toca
      if (etiqueta && Number(etiqueta) === msLocal) continue;

      // Fechas distintas: se baja la de Drive y se JUNTAN los resaltados de las dos
      // (antes la más nueva reemplazaba entera a la otra y se perdían cosas)
      const dlRes = await driveFetch(`https://www.googleapis.com/drive/v3/files/${rFile.id}?alt=media`);
      const remoteDoc = await dlRes.json();
      await fusionarYGuardar(appFolderId, local, remoteDoc, rFile.id);
    }

    // 5. Los que están solo en este equipo se suben
    for (const doc of localDocs) {
      if (!vistos.has(doc.id)) {
        await subirDocumento(appFolderId, doc);
      }
    }

    if (window.runQuipuTrafficLight) window.runQuipuTrafficLight(250);
    return true;
  }

  // Sube un archivo nuevo (parentId + fileName) o reemplaza uno existente (fileId)
  async function uploadMultipartFile(parentId, fileName, mimeType, content, extraMetadata = {}, fileId = null) {
    const boundary = '-------quipu_boundary_2026';
    const meta = Object.assign({}, extraMetadata);
    if (!fileId) {
      meta.name = fileName;
      meta.parents = [parentId];
    }
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${content}\r\n` +
      `--${boundary}--`;

    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    return driveFetch(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    });
  }

  return { init, signIn, isConnected, syncAll, claveDeAnotacion, fusionarAnotaciones };
})();
